"use strict";

const API = "/api/v1/reports";
const PAGE_SIZE = 20;
const TITLE_PREFIX = /^\[D33-[0-9a-f]{12}\] /;
const MEETING_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

const CATEGORIES = {
  EXPERIMENT: "실험",
  DAILY_WORK: "일일업무",
  RESEARCH_PLAN: "연구계획",
  DATA_PROCESSING: "데이터처리",
  PROMPT: "프롬프트",
  MEETING: "회의록",
};

// type: date | text | textarea, optional: 빈 문자열 허용
const DETAIL_FIELDS = {
  EXPERIMENT: [
    { key: "experiment_date", label: "실험일자", type: "date" },
    { key: "hypothesis", label: "가설", type: "textarea" },
    { key: "result_summary", label: "결과", type: "textarea" },
  ],
  DAILY_WORK: [
    { key: "work_date", label: "업무일자", type: "date" },
    { key: "progress", label: "진행상황", type: "textarea" },
    { key: "blockers", label: "장애요인", type: "textarea", optional: true },
  ],
  RESEARCH_PLAN: [
    { key: "research_goal", label: "목표", type: "textarea" },
    { key: "methodology", label: "방법", type: "textarea" },
    { key: "target_date", label: "목표일자", type: "date" },
  ],
  DATA_PROCESSING: [
    { key: "dataset_name", label: "데이터셋명", type: "text" },
    { key: "processing_steps", label: "처리 과정", type: "textarea" },
    { key: "quality_notes", label: "품질 메모", type: "textarea", optional: true },
  ],
  PROMPT: [
    { key: "purpose", label: "목적", type: "textarea" },
    { key: "prompt_text", label: "프롬프트 원문", type: "textarea" },
  ],
  MEETING: [
    { key: "meeting_at", label: "회의일시", type: "text", placeholder: "2026-12-03T10:00:00+09:00" },
    { key: "attendees", label: "참석자", type: "textarea" },
    { key: "decisions", label: "결정사항", type: "textarea" },
  ],
};

const COMMON_FIELDS = [
  { key: "title", label: "제목" },
  { key: "author", label: "작성자" },
  { key: "content", label: "본문" },
  { key: "overview", label: "검색용 개요", minLength: 10 },
];

const state = {
  // 목록에 적용된 검색 조건. 입력창을 고치기만 해서는 바뀌지 않는다.
  query: { category: "", keyword: "", page: 1 },
  rows: [],
  total: 0,
  mode: "empty", // empty | view | create | edit
  report: null,  // 서버에서 받은 현재 상세 (ReportDetail)
  dirty: false,
  busy: false,
};

const $ = (id) => document.getElementById(id);

/* ---------- API ---------- */

async function request(url, options = {}) {
  let response;
  try {
    response = await fetch(url, options);
  } catch {
    throw { status: 0, message: "서버에 연결할 수 없습니다." };
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const message = body?.error?.message || "요청을 처리하지 못했습니다.";
    throw { status: response.status, message };
  }
  if (body === null) {
    throw { status: response.status, message: "서버 응답을 해석할 수 없습니다." };
  }
  return body;
}

function jsonRequest(method, payload) {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  };
}

function errorText(error) {
  if (!error.status) return error.message;
  return `${error.message} (HTTP ${error.status})`;
}

/* ---------- 화면 공통 ---------- */

function showStatus(message, type = "") {
  const box = $("status");
  box.textContent = message;
  box.className = `status ${type}`;
}

function updateButtons() {
  const { busy, mode, report, query, total } = state;
  const editing = mode === "create" || mode === "edit";
  const canChange = mode === "view" && report?.editable === true;

  $("edit-button").disabled = busy || !canChange;
  $("delete-button").disabled = busy || !canChange;
  $("save-button").disabled = busy || !editing;
  $("cancel-button").disabled = busy || mode === "empty";
  $("new-button").disabled = busy;
  $("search-form").querySelector("[type=submit]").disabled = busy;
  $("prev-button").disabled = busy || query.page <= 1;
  $("next-button").disabled = busy || query.page * PAGE_SIZE >= total;
  document.querySelectorAll("#report-rows button").forEach((button) => {
    button.disabled = busy;
  });

  // 요청 처리 중에는 입력값이 바뀌지 않도록 잠근다.
  $("report-form").querySelectorAll("input, textarea").forEach((input) => {
    input.readOnly = busy || !editing;
  });
  $("category_code").disabled = busy || mode !== "create"; // 등록 후 유형 변경 불가
}

// 요청이 겹치지 않도록 한 번에 하나의 작업만 실행한다.
async function runBusy(task) {
  if (state.busy) return;
  state.busy = true;
  updateButtons();
  try {
    await task();
  } finally {
    state.busy = false;
    updateButtons();
  }
}

function confirmDiscard() {
  return !state.dirty || window.confirm("저장하지 않은 입력 내용을 버릴까요?");
}

/* ---------- 목록 ---------- */

async function loadList() {
  const { category, keyword, page } = state.query;
  const params = new URLSearchParams({ page, page_size: PAGE_SIZE });
  if (category) params.set("category_code", category);
  if (keyword) params.set("keyword", keyword);

  let data;
  try {
    data = await request(`${API}?${params}`);
  } catch (error) {
    // 이전 검색 결과가 새 결과처럼 보이지 않게 비운다.
    state.rows = [];
    state.total = 0;
    renderList("목록을 불러오지 못했습니다.");
    throw error;
  }

  // 삭제 등으로 현재 페이지가 범위를 벗어나면 마지막 페이지로 이동한다.
  const lastPage = Math.max(1, Math.ceil(data.total / PAGE_SIZE));
  if (page > lastPage) {
    state.query.page = lastPage;
    return loadList();
  }

  state.rows = data.rows;
  state.total = data.total;
  renderList("검색 결과가 없습니다.");
}

function renderList(emptyMessage = "검색 결과가 없습니다.") {
  const tbody = $("report-rows");
  tbody.replaceChildren();

  if (state.rows.length === 0) {
    const cell = tbody.insertRow().insertCell();
    cell.colSpan = 5;
    cell.textContent = emptyMessage;
  }

  for (const row of state.rows) {
    const tr = tbody.insertRow();
    tr.classList.toggle("selected", row.report_id === state.report?.report_id);
    tr.insertCell().textContent = row.report_id;
    const titleCell = tr.insertCell();
    titleCell.className = "title-cell";
    titleCell.textContent = row.title;
    tr.insertCell().textContent = CATEGORIES[row.category_code] || row.category_code;
    tr.insertCell().textContent = row.revision;

    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "조회";
    button.disabled = state.busy;
    button.addEventListener("click", () => openReport(row.report_id));
    tr.insertCell().append(button);
  }

  const totalPages = Math.max(1, Math.ceil(state.total / PAGE_SIZE));
  $("page-info").textContent = `${state.query.page} / ${totalPages} (총 ${state.total}건)`;
  updateButtons();
}

async function searchList(changes) {
  await runBusy(async () => {
    Object.assign(state.query, changes);
    showStatus("목록을 불러오는 중...");
    try {
      await loadList();
      showStatus(`목록 조회 완료: 총 ${state.total}건`, "success");
    } catch (error) {
      showStatus(`목록 조회 실패: ${errorText(error)}`, "error");
    }
  });
}

/* ---------- 상세 / 폼 ---------- */

function renderDetailFields(category, values = {}) {
  const container = $("detail-fields");
  container.replaceChildren();

  for (const field of DETAIL_FIELDS[category]) {
    const label = document.createElement("label");
    label.append(field.optional ? `${field.label} (선택)` : field.label);

    const input = document.createElement(field.type === "textarea" ? "textarea" : "input");
    if (field.type === "textarea") {
      input.rows = 3;
      label.className = "wide";
    } else {
      input.type = field.type;
      if (field.type === "date") input.max = "9999-12-31";
    }
    input.id = `detail-${field.key}`;
    input.maxLength = 20000;
    input.placeholder = field.placeholder || "";
    input.value = values[field.key] || "";

    label.append(input);
    container.append(label);
  }
}

function fillForm(report) {
  const category = report?.category_code || "DAILY_WORK";
  $("category_code").value = category;

  for (const { key } of COMMON_FIELDS) {
    $(key).value = report?.[key] || "";
  }
  renderDetailFields(category, report?.details);
}

// 화면 상태를 바꾸는 유일한 함수.
function setMode(mode, report = null) {
  state.mode = mode;
  state.report = report;
  state.dirty = false;

  const editing = mode === "create" || mode === "edit";
  $("report-form").hidden = mode === "empty";
  $("empty-hint").hidden = mode !== "empty";
  $("form-title").textContent =
    { empty: "상세 / 등록 / 수정", view: "보고서 상세", create: "보고서 등록", edit: "보고서 수정" }[mode];

  if (mode !== "empty") {
    fillForm(report);
    // 편집할 때는 서버가 관리하는 제목 prefix를 빼고 보여준다.
    if (mode === "edit") $("title").value = report.title.replace(TITLE_PREFIX, "");
    // 상세 보기에서는 prefix가 붙은 긴 제목도 그대로 보여준다.
    if (editing) $("title").maxLength = 170;
    else $("title").removeAttribute("maxlength");
  }

  let meta = "";
  if (report) {
    meta = `ID ${report.report_id} · Revision ${report.revision} · 인덱스 ${report.index_status}`;
    if (report.active_version_no !== null && report.active_version_no !== undefined) {
      meta += ` · 프롬프트 버전 ${report.active_version_no}`;
    }
    if (!report.editable) meta += " · 조회 전용";
  }
  $("report-meta").textContent = meta;

  renderList(); // 선택 행 표시와 버튼 상태 갱신
}

async function fetchReport(reportId) {
  const report = await request(`${API}/${reportId}`);
  setMode("view", report);
  return report;
}

// 404: 이미 없는 보고서이므로 상세를 닫고 목록을 갱신한다.
async function closeMissingReport(error) {
  setMode("empty");
  try {
    await loadList();
    showStatus(errorText(error), "error");
  } catch (listError) {
    showStatus(`${errorText(error)} 목록 갱신도 실패했습니다: ${errorText(listError)}`, "error");
  }
}

async function openReport(reportId) {
  if (state.busy || !confirmDiscard()) return;
  await runBusy(async () => {
    showStatus("상세를 불러오는 중...");
    try {
      const report = await fetchReport(reportId);
      showStatus(
        report.editable ? "상세 조회 완료" : "상세 조회 완료: 조회 전용 보고서입니다.",
        "success",
      );
    } catch (error) {
      if (error.status === 404) await closeMissingReport(error);
      else showStatus(`상세 조회 실패: ${errorText(error)}`, "error");
    }
  });
}

// 폼 값을 읽는다. 입력이 잘못되면 해당 칸에 focus를 주고 null을 반환한다.
function readForm() {
  const reject = (id, message) => {
    showStatus(message, "error");
    $(id).focus();
    return null;
  };

  const category = $("category_code").value;
  const draft = { category_code: category };

  for (const { key, label, minLength = 1 } of COMMON_FIELDS) {
    const value = $(key).value.trim();
    if (!value) return reject(key, `${label}은(는) 필수 입력입니다.`);
    if ([...value].length < minLength) {
      return reject(key, `${label}은(는) ${minLength}자 이상 입력하세요.`);
    }
    draft[key] = value;
  }

  draft.details = {};
  for (const { key, label, type, optional } of DETAIL_FIELDS[category]) {
    const id = `detail-${key}`;
    const value = $(id).value.trim();
    if (!value && !optional) {
      const hint = type === "date" ? " 올바른 날짜를 선택하세요." : "";
      return reject(id, `${label}은(는) 필수 입력입니다.${hint}`);
    }
    if (key === "meeting_at" && !MEETING_AT.test(value)) {
      return reject(id, `${label}는 시간대를 포함해 입력하세요. 예: 2026-12-03T10:00:00+09:00`);
    }
    draft.details[key] = value;
  }
  return draft;
}

async function saveReport(event) {
  event.preventDefault();
  if (state.busy || (state.mode !== "create" && state.mode !== "edit")) return;

  const draft = readForm();
  if (!draft) return;

  const creating = state.mode === "create";
  const action = creating ? "등록" : "수정";

  await runBusy(async () => {
    showStatus(`${action} 처리 중...`);
    let saved;
    try {
      saved = creating
        ? await request(API, jsonRequest("POST", draft))
        : await request(
            `${API}/${state.report.report_id}`,
            jsonRequest("PUT", { ...draft, revision: state.report.revision }),
          );
    } catch (error) {
      if (error.status === 404) {
        await closeMissingReport(error);
      } else if (error.status === 409) {
        // 자동으로 덮어쓰지 않는다. 입력값을 남겨 두고 사용자가 다시 조회하게 한다.
        showStatus(
          `${action} 실패: ${errorText(error)} 필요한 입력 내용을 복사한 뒤 '취소'를 누르면 최신 내용을 불러옵니다.`,
          "error",
        );
      } else if (!error.status || error.status >= 500) {
        showStatus(
          `${action} 실패: ${errorText(error)} 다시 저장하기 전에 목록에서 반영 여부를 확인하세요.`,
          "error",
        );
      } else {
        showStatus(`${action} 실패: ${errorText(error)}`, "error");
      }
      return;
    }

    setMode("view", saved);
    const done = `${action} 완료: ID ${saved.report_id}, Revision ${saved.revision}`;
    try {
      await loadList();
      showStatus(done, "success");
    } catch (error) {
      showStatus(`${done}. 단, 목록 새로고침은 실패했습니다: ${errorText(error)}`, "error");
    }
  });
}

async function deleteReport() {
  const report = state.report;
  if (state.busy || state.mode !== "view" || !report?.editable) return;
  if (!window.confirm(`ID ${report.report_id} 보고서를 삭제할까요?\n${report.title}`)) return;

  await runBusy(async () => {
    showStatus("삭제 처리 중...");
    try {
      await request(`${API}/${report.report_id}?revision=${report.revision}`, { method: "DELETE" });
    } catch (error) {
      if (error.status === 404) {
        await closeMissingReport(error);
      } else if (error.status === 409) {
        try {
          await fetchReport(report.report_id);
          showStatus(
            `삭제 실패: ${errorText(error)} 최신 내용을 불러왔으니 확인 후 다시 삭제하세요.`,
            "error",
          );
        } catch (reloadError) {
          showStatus(`삭제 실패: 최신 내용도 불러오지 못했습니다. ${errorText(reloadError)}`, "error");
        }
      } else {
        showStatus(`삭제 실패: ${errorText(error)}`, "error");
      }
      return;
    }

    setMode("empty");
    const done = `삭제 완료: ID ${report.report_id}`;
    try {
      await loadList();
      showStatus(done, "success");
    } catch (error) {
      showStatus(`${done}. 단, 목록 새로고침은 실패했습니다: ${errorText(error)}`, "error");
    }
  });
}

// 수정 중 취소하면 서버의 최신 내용을 다시 불러온다.
async function cancelForm() {
  if (state.busy || !confirmDiscard()) return;

  if (state.mode !== "edit") {
    setMode("empty");
    showStatus("취소했습니다.");
    return;
  }

  const reportId = state.report.report_id;
  await runBusy(async () => {
    showStatus("최신 내용을 불러오는 중...");
    try {
      await fetchReport(reportId);
      showStatus("수정을 취소했습니다.");
    } catch (error) {
      if (error.status === 404) await closeMissingReport(error);
      else showStatus(`최신 내용 조회 실패: ${errorText(error)}`, "error");
    }
  });
}

/* ---------- 초기화 ---------- */

function init() {
  for (const [code, name] of Object.entries(CATEGORIES)) {
    $("search-category").add(new Option(name, code));
    $("category_code").add(new Option(name, code));
  }

  $("search-form").addEventListener("submit", (event) => {
    event.preventDefault();
    searchList({
      category: $("search-category").value,
      keyword: $("search-keyword").value.trim(),
      page: 1,
    });
  });
  $("prev-button").addEventListener("click", () => searchList({ page: state.query.page - 1 }));
  $("next-button").addEventListener("click", () => searchList({ page: state.query.page + 1 }));

  $("new-button").addEventListener("click", () => {
    if (!confirmDiscard()) return;
    setMode("create");
    showStatus("새 보고서를 입력하세요.");
    $("title").focus();
  });
  $("edit-button").addEventListener("click", () => {
    setMode("edit", state.report);
    showStatus("내용을 수정한 뒤 '저장'을 누르세요.");
  });
  $("delete-button").addEventListener("click", deleteReport);
  $("cancel-button").addEventListener("click", cancelForm);

  $("report-form").addEventListener("submit", saveReport);
  $("report-form").addEventListener("input", () => {
    state.dirty = true;
  });
  $("category_code").addEventListener("change", (event) => {
    renderDetailFields(event.target.value);
    updateButtons();
  });

  searchList({});
}

init();
