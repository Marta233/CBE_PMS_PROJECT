// PerformancePlanning.tsx — Table shows EXACTLY what LLM returns, per-row edit modal

import { useState, useEffect, Fragment } from 'react';
import {
  Sparkles, Plus, ChevronDown, ChevronRight, Save, Edit2, Trash2,
  RefreshCw, AlertCircle, Target, X, Check, Download, Scale, Info,
  FolderOpen, Clock, Trash,
} from 'lucide-react';
import Layout from '../components/Layout';
import { type ObjectiveSet } from '../types';
import { useJobTitles, useOrgTree } from '../lib/org';

import { API_URL } from '../lib/api';

type ObjectiveCategory = 'Cannot Exceed' | 'Can Exceed' | 'Major Critical';

const CATEGORIES: ObjectiveCategory[] = ['Cannot Exceed', 'Can Exceed', 'Major Critical'];

function categoryBadgeCls(category: string): string {
  if (category === 'Major Critical')
    return 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300';
  if (category === 'Cannot Exceed')
    return 'bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300';
  return 'bg-green-50 text-green-700 dark:bg-green-900/30 dark:text-green-300';
}

// ── Exact shape the backend/LLM returns ──────────────────────────────────────
interface AppraisalLogic {
  rating_5: string;
  rating_4: string;
  rating_3: string;
  rating_2: string;
  rating_1: string;
}

interface LLMObjective {
  id:              string;   // client-only
  objective:       string;
  measure:         string;
  target:          string;
  weight_percent:  number;
  category:        ObjectiveCategory;
  tracking_source: string;
  time_frame:      string;
  source?:         string;
  bsc_kpi?:                    string;
  bsc_strategic_objective?:    string;
  los_alignment?:              string;
  appraisal_logic?:            AppraisalLogic;
}

interface BackendObjective {
  objective: string; measure: string; target: string;
  weight_percent: number; category: string;
  tracking_source: string; time_frame: string;
  source?: string;
  bsc_kpi?: string;
  bsc_strategic_objective?: string;
  los_alignment?: string;
  appraisal_logic?: AppraisalLogic;
}

interface EmployeeProfile {
  division:    string;
  department:  string;
  unit:        string;
  job_title:   string;
  job_grade:   number | string;
  grade_band:  string;
}

interface BackendResponse {
  employee_profile: EmployeeProfile;
  objectives: BackendObjective[];
  total_weight: number;
  pipeline_meta?: Record<string, unknown>;
}

interface JobAcceptedResponse {
  job_id: string;
  status: string;
  poll_url: string;
  message?: string;
}

interface JobStatusResponse {
  job_id: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  result?: BackendResponse;
  partial_result?: BackendResponse;
  progress?: {
    stage?: string;
    message?: string;
  };
  error?: string;
  detail?: Record<string, unknown>;
}

const POLL_INTERVAL_MS = 3000;
const POLL_TIMEOUT_MS = 120 * 60 * 1000;

async function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function pollJobUntilDone(
  pollUrl: string,
  onProgress?: (partial: BackendResponse, progress?: JobStatusResponse['progress']) => void,
): Promise<{ data: BackendResponse; warning?: string }> {
  const started = Date.now();
  const url = pollUrl.startsWith('http') ? pollUrl : `${API_URL}${pollUrl}`;
  let latestPartial: BackendResponse | null = null;
  let latestProgress: JobStatusResponse['progress'] | undefined;

  while (Date.now() - started < POLL_TIMEOUT_MS) {
    const res = await fetch(url);
    if (!res.ok) {
      let detail: unknown = null;
      try {
        const body = await res.json();
        detail = body.detail ?? body.message ?? null;
      } catch {
        detail = res.statusText;
      }
      throw new Error(friendlyApiError(res.status, detail));
    }

    const job: JobStatusResponse = await res.json();
    if (job.partial_result) {
      latestPartial = job.partial_result;
      latestProgress = job.progress;
      onProgress?.(job.partial_result, job.progress);
    }

    if (job.status === 'completed' && job.result) {
      return { data: job.result };
    }
    if (job.status === 'failed') {
      if (latestPartial) {
        return {
          data: latestPartial,
          warning:
            latestProgress?.message ??
            'Generation partially completed. Step 3 failed, so appraisal logic was not generated for all objectives.',
        };
      }
      throw new Error(friendlyApiError(502, job.detail ?? job.error ?? 'Generation failed.'));
    }

    await sleep(POLL_INTERVAL_MS);
  }

  throw new Error('Generation is taking longer than expected. Please try again in a few minutes.');
}

const APPRAISAL_RATINGS = [
  { key: 'rating_5' as const, label: '5', title: 'Outstanding',  ring: 'ring-emerald-200 dark:ring-emerald-800', bg: 'bg-emerald-50 dark:bg-emerald-900/20', badge: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300' },
  { key: 'rating_4' as const, label: '4', title: 'Exceeds',      ring: 'ring-blue-200 dark:ring-blue-800',     bg: 'bg-blue-50 dark:bg-blue-900/20',     badge: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300' },
  { key: 'rating_3' as const, label: '3', title: 'Meets',        ring: 'ring-amber-200 dark:ring-amber-800',   bg: 'bg-amber-50 dark:bg-amber-900/20',   badge: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300' },
  { key: 'rating_2' as const, label: '2', title: 'Partially',    ring: 'ring-orange-200 dark:ring-orange-800', bg: 'bg-orange-50 dark:bg-orange-900/20', badge: 'bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-300' },
  { key: 'rating_1' as const, label: '1', title: 'Unsatisfactory', ring: 'ring-red-200 dark:ring-red-800',     bg: 'bg-red-50 dark:bg-red-900/20',       badge: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300' },
];

const EMPTY_APPRAISAL: AppraisalLogic = {
  rating_5: '', rating_4: '', rating_3: '', rating_2: '', rating_1: '',
};

function formatGradeBand(band: string): string {
  return band.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

function uid() { return Math.random().toString(36).slice(2) + Date.now().toString(36); }

function fromBackend(b: BackendObjective): LLMObjective {
  return {
    id:              uid(),
    objective:       b.objective,
    measure:         b.measure,
    target:          b.target,
    weight_percent:  b.weight_percent,
    category:        b.category as ObjectiveCategory,
    tracking_source: b.tracking_source,
    time_frame:      b.time_frame,
    source:          b.source,
    bsc_kpi:                    b.bsc_kpi,
    bsc_strategic_objective:    b.bsc_strategic_objective,
    los_alignment:              b.los_alignment,
    appraisal_logic:            b.appraisal_logic,
  };
}

function detailMessage(detail: unknown): string {
  if (typeof detail === 'string') return detail;
  if (typeof detail === 'object' && detail !== null) {
    const obj = detail as Record<string, unknown>;
    if (typeof obj.message === 'string') return obj.message;
  }
  return '';
}

function detailErrorCode(detail: unknown): string | null {
  if (typeof detail === 'object' && detail !== null) {
    const code = (detail as Record<string, unknown>).error;
    if (typeof code === 'string') return code;
  }
  return null;
}

function friendlyApiError(status: number, detail: unknown): string {
  const text = detailMessage(detail);
  const code = detailErrorCode(detail);

  if (code === 'server_initializing' || text.toLowerCase().includes('initializing'))
    return text || 'The server is still starting up. Please wait a moment and try again.';

  if (code === 'llm_unavailable' || text.toLowerCase().includes('llm unavailable'))
    return text || 'The AI service (Ollama) is not available. Please ensure Ollama is running, then try again.';

  if (status === 503)
    return text || 'The server is temporarily unavailable. Please try again shortly.';

  if (status === 422 && typeof detail === 'object' && detail !== null) {
    const obj = detail as Record<string, unknown>;
    if (obj.error === 'retrieval_incomplete' && typeof obj.message === 'string')
      return obj.message;
  }

  if (text.includes('Extraction failed'))
    return 'We could not find role information for your selection. Check division, department, and job title, then try again.';

  if (code === 'invalid_json' || text.includes('invalid JSON') || text.includes('JSONDecodeError'))
    return 'The AI returned an unexpected response after several attempts. Please try generating again.';

  if (text.includes('Step 1') && text.includes('drafts'))
    return 'The AI did not produce enough objective ideas. Please try again.';

  if (text.includes('Step 2') && text.includes('objectives'))
    return 'The AI did not return the full set of objectives. Please try again.';

  if (text.includes('Step 3'))
    return 'The AI did not complete appraisal ratings for all objectives. Please try again.';

  if (typeof detail === 'object' && detail !== null) {
    const obj = detail as Record<string, unknown>;
    if (Array.isArray(obj.validation_errors) && obj.validation_errors.length > 0)
      return 'Some objectives were missing required fields. Please try generating again.';
    if (typeof obj.message === 'string')
      return obj.message;
  }

  if (status === 502)
    return 'Objective generation did not complete successfully. Please try again.';
  if (status === 422)
    return text || 'Required role information is missing from the system. Please contact the PMS team.';
  if (status === 500)
    return 'Something went wrong while preparing your request. Please try again.';

  return 'We could not generate objectives this time. Please try again.';
}

async function callAPI(
  division: string, department: string, unit: string,
  jobTitle: string, jobGrade: string, count: number,
  onProgress?: (partialRows: LLMObjective[], profile: EmployeeProfile, progressText?: string) => void,
  continueWithoutWorkPlan = false,
): Promise<{ objectives: LLMObjective[]; employeeProfile: EmployeeProfile; warning?: string }> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}/api/generate`, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({
        division, department, unit,
        job_title: jobTitle, job_grade: jobGrade, num_objectives: count,
        continue_without_work_plan: continueWithoutWorkPlan,
      }),
    });
  } catch {
    throw new Error(
      'Could not reach the server. If it is still starting up, wait a few seconds and try again.',
    );
  }

  if (res.status === 202) {
    const accepted: JobAcceptedResponse = await res.json();
    const { data, warning } = await pollJobUntilDone(accepted.poll_url, (partial, progress) => {
      onProgress?.(
        partial.objectives.map(fromBackend),
        partial.employee_profile,
        progress?.message,
      );
    });
    return {
      objectives:      data.objectives.map(fromBackend),
      employeeProfile: data.employee_profile,
      warning,
    };
  }

  if (!res.ok) {
    let detail: unknown = null;
    try {
      const body = await res.json();
      detail = body.detail ?? body.message ?? null;
    } catch {
      detail = await res.text().catch(() => res.statusText);
    }
    if (
      res.status === 422
      && typeof detail === 'object'
      && detail !== null
      && (detail as Record<string, unknown>).error === 'work_plan_missing'
    ) {
      const message = String((detail as Record<string, unknown>).message
        || 'Generation would be better if a work plan were attached for this unit. You can continue without one.');
      const notice = new Error(message);
      (notice as Error & { code?: string }).code = 'work_plan_missing';
      throw notice;
    }
    throw new Error(friendlyApiError(res.status, detail));
  }
  const data: BackendResponse = await res.json();
  return {
    objectives:      data.objectives.map(fromBackend),
    employeeProfile: data.employee_profile,
    warning: undefined,
  };
}

// ── Downloads ─────────────────────────────────────────────────────────────────
function downloadCSV(
  rows: LLMObjective[],
  meta: ObjectiveSet | null,
  profile: EmployeeProfile | null,
) {
  const esc = (s: string) => `"${String(s ?? '').replace(/"/g, '""')}"`;

  const metaLines = [
    meta ? `Division,${meta.division}` : '',
    meta ? `Department,${meta.department}` : '',
    meta ? `Unit,${meta.unit}` : '',
    meta ? `Job Title,${meta.job_title}` : '',
    profile?.grade_band ? `Grade Band,${formatGradeBand(profile.grade_band)}` : '',
    `Generated,${new Date().toLocaleString()}`,
    '',
  ].filter(Boolean);

  const objectivesHeader = [
    '#', 'Objective', 'Measure', 'Target', 'Weight (%)', 'Category',
    'BSC KPI', 'BSC Strategic Objective', 'LOS Alignment',
  ];
  const objectivesBody = rows.map((r, i) => [
    i + 1,
    esc(r.objective),
    esc(r.measure),
    esc(r.target),
    r.weight_percent,
    esc(r.category),
    esc(r.bsc_kpi ?? ''),
    esc(r.bsc_strategic_objective ?? ''),
    esc(r.los_alignment ?? ''),
  ].join(','));

  const appraisalHeader = [
    '#', 'Objective',
    ...APPRAISAL_RATINGS.map(ar => `Rating ${ar.label} - ${ar.title}`),
  ];
  const appraisalBody = rows.map((r, i) => {
    const a = r.appraisal_logic ?? EMPTY_APPRAISAL;
    return [
      i + 1,
      esc(r.objective),
      ...APPRAISAL_RATINGS.map(ar => esc(a[ar.key])),
    ].join(',');
  });

  const lines = [
    ...metaLines,
    objectivesHeader.join(','),
    ...objectivesBody,
    '',
    'Appraisal',
    appraisalHeader.join(','),
    ...appraisalBody,
  ];

  const csv  = lines.join('\n');
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a'); a.href = url; a.download = 'objectives.csv'; a.click();
  URL.revokeObjectURL(url);
}

function downloadJSON(
  rows: LLMObjective[],
  meta: ObjectiveSet | null,
  profile: EmployeeProfile | null,
) {
  const payload = {
    employee_profile: profile ?? meta ?? {},
    generated_at: new Date().toISOString(),
    objectives: rows.map(({ id, ...rest }) => rest),
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a'); a.href = url; a.download = 'objectives.json'; a.click();
  URL.revokeObjectURL(url);
}

// ── Local persistence (browser localStorage) ────────────────────────────────
// Two layers:
//  1. A single "working draft" that auto-saves on every change, so a page
//     refresh or accidental tab close never loses in-progress work.
//  2. A list of explicitly "Saved" sets (one entry per Save & Activate),
//     so past generations stay available to reopen later on this device.
const DRAFT_STORAGE_KEY = 'pms:performance-planning:draft:v1';
const SAVED_SETS_STORAGE_KEY = 'pms:performance-planning:saved-sets:v1';

interface PersistedDraft {
  division: string;
  department: string;
  unit: string;
  jobTitle: string;
  jobGrade: string;
  numObjectives: number;
  currentSet: ObjectiveSet | null;
  employeeProfile: EmployeeProfile | null;
  objectives: LLMObjective[];
}

interface SavedObjectiveSet {
  id: string;
  meta: ObjectiveSet;
  employeeProfile: EmployeeProfile | null;
  objectives: LLMObjective[];
  savedAt: string;
}

function safeParse<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function loadDraftFromStorage(): PersistedDraft | null {
  if (typeof window === 'undefined') return null;
  return safeParse<PersistedDraft>(localStorage.getItem(DRAFT_STORAGE_KEY));
}

function saveDraftToStorage(draft: PersistedDraft) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draft));
  } catch (err) {
    console.warn('Could not save draft locally:', err);
  }
}

function clearDraftStorage() {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(DRAFT_STORAGE_KEY);
  } catch {
    // ignore
  }
}

function loadSavedSets(): SavedObjectiveSet[] {
  if (typeof window === 'undefined') return [];
  const parsed = safeParse<SavedObjectiveSet[]>(localStorage.getItem(SAVED_SETS_STORAGE_KEY));
  return Array.isArray(parsed) ? parsed : [];
}

function persistSavedSets(sets: SavedObjectiveSet[]) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(SAVED_SETS_STORAGE_KEY, JSON.stringify(sets));
  } catch (err) {
    console.warn('Could not persist saved sets locally:', err);
  }
}

function upsertSavedSet(set: SavedObjectiveSet): SavedObjectiveSet[] {
  const existing = loadSavedSets();
  const idx = existing.findIndex(s => s.id === set.id);
  const next = idx >= 0
    ? existing.map((s, i) => (i === idx ? set : s))
    : [set, ...existing];
  persistSavedSets(next);
  return next;
}

function removeSavedSet(id: string): SavedObjectiveSet[] {
  const next = loadSavedSets().filter(s => s.id !== id);
  persistSavedSets(next);
  return next;
}

type ObjectiveFormData = {
  objective:       string;
  measure:         string;
  target:          string;
  weight_percent:  string;
  category:        string;
  tracking_source: string;
  time_frame:      string;
};

const EMPTY_FORM: ObjectiveFormData = {
  objective:       '',
  measure:         '',
  target:          '',
  weight_percent:  '',
  category:        '',
  tracking_source: '',
  time_frame:      '',
};

function formFromRow(row: LLMObjective): ObjectiveFormData {
  return {
    objective:       row.objective,
    measure:         row.measure,
    target:          row.target,
    weight_percent:  String(row.weight_percent),
    category:        row.category,
    tracking_source: row.tracking_source,
    time_frame:      row.time_frame,
  };
}

function validateForm(d: ObjectiveFormData): Partial<Record<keyof ObjectiveFormData, string>> {
  const errors: Partial<Record<keyof ObjectiveFormData, string>> = {};
  if (!d.objective.trim()) errors.objective = 'Objective is required';
  if (!d.measure.trim()) errors.measure = 'Measure is required';
  if (!d.target.trim()) errors.target = 'Target is required';
  if (!d.weight_percent.trim() || isNaN(Number(d.weight_percent)) || Number(d.weight_percent) <= 0)
    errors.weight_percent = 'Enter a valid weight greater than 0';
  if (!d.category) errors.category = 'Category is required';
  if (!d.tracking_source) errors.tracking_source = 'Tracking source is required';
  if (!d.time_frame) errors.time_frame = 'Time frame is required';
  return errors;
}

// ── Add / Edit modal ────────────────────────────────────────────────────────
function ObjectiveFormModal({
  mode, row, isCriticalRow, onSave, onClose,
}: {
  mode:           'add' | 'edit';
  row?:           LLMObjective;
  isCriticalRow?: boolean;
  onSave:         (updated: LLMObjective) => void;
  onClose:        () => void;
}) {
  const [d, setD] = useState<ObjectiveFormData>(
    mode === 'edit' && row ? formFromRow(row) : { ...EMPTY_FORM },
  );
  const [errors, setErrors] = useState<Partial<Record<keyof ObjectiveFormData, string>>>({});

  const inputCls = (field: keyof ObjectiveFormData) =>
    `w-full px-3 py-2 rounded-lg border text-sm text-slate-800 dark:text-slate-100 bg-white dark:bg-slate-700 focus:outline-none focus:ring-2 transition-all ${
      errors[field]
        ? 'border-red-400 focus:ring-red-300'
        : 'border-slate-200 dark:border-slate-600 focus:ring-purple-300'
    }`;

  const selectCls = (field: keyof ObjectiveFormData) =>
    `${inputCls(field)} ${!d[field] ? 'text-slate-400' : ''}`;

  function handleSubmit() {
    const nextErrors = validateForm(d);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    onSave({
      id:              row?.id ?? uid(),
      objective:       d.objective.trim(),
      measure:         d.measure.trim(),
      target:          d.target.trim(),
      weight_percent:  parseFloat(d.weight_percent),
      category:        d.category as ObjectiveCategory,
      tracking_source: d.tracking_source,
      time_frame:      d.time_frame,
      source:                    row?.source,
      bsc_kpi:                   row?.bsc_kpi,
      bsc_strategic_objective:   row?.bsc_strategic_objective,
      los_alignment:             row?.los_alignment,
      appraisal_logic:           row?.appraisal_logic,
    });
  }

  const isAdd = mode === 'add';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(0,0,0,0.5)' }}>
      <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-2xl w-full max-w-xl max-h-[90vh] flex flex-col">

        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 dark:border-slate-700">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg flex items-center justify-center text-white"
              style={{ backgroundColor: '#892d8f' }}>
              {isAdd ? <Plus size={13} /> : <Edit2 size={13} />}
            </div>
            <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">
              {isAdd ? 'Add Objective' : 'Edit Objective'}
            </h2>
          </div>
          <button onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-400 hover:text-slate-600 transition-colors">
            <X size={16} />
          </button>
        </div>

        {/* Fields */}
        <div className="overflow-y-auto flex-1 px-6 py-5 space-y-4">

          <div>
            <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1.5">
              Objective <span className="text-red-500">*</span>
            </label>
            <textarea rows={3} value={d.objective}
              onChange={e => { setD(p => ({ ...p, objective: e.target.value })); setErrors(p => ({ ...p, objective: undefined })); }}
              placeholder="e.g. Increase active channel users by 15% within Q2"
              className={`${inputCls('objective')} resize-none`} />
            {errors.objective && <p className="mt-1 text-xs text-red-500">{errors.objective}</p>}
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1.5">
                Measure <span className="text-red-500">*</span>
              </label>
              <input type="text" value={d.measure}
                onChange={e => { setD(p => ({ ...p, measure: e.target.value })); setErrors(p => ({ ...p, measure: undefined })); }}
                placeholder="e.g. Percentage, Number, Quality"
                className={inputCls('measure')} />
              {errors.measure && <p className="mt-1 text-xs text-red-500">{errors.measure}</p>}
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1.5">
                Target <span className="text-red-500">*</span>
              </label>
              <input type="text" value={d.target}
                onChange={e => { setD(p => ({ ...p, target: e.target.value })); setErrors(p => ({ ...p, target: undefined })); }}
                placeholder="e.g. As per quarterly action plan of 100%"
                className={inputCls('target')} />
              {errors.target && <p className="mt-1 text-xs text-red-500">{errors.target}</p>}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1.5">
                Weight (%) <span className="text-red-500">*</span>
              </label>
              <input type="number" min={0.1} max={100} step={0.1} value={d.weight_percent}
                onChange={e => { setD(p => ({ ...p, weight_percent: e.target.value })); setErrors(p => ({ ...p, weight_percent: undefined })); }}
                placeholder="e.g. 10"
                className={inputCls('weight_percent')} />
              {errors.weight_percent && <p className="mt-1 text-xs text-red-500">{errors.weight_percent}</p>}
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1.5">
                Category <span className="text-red-500">*</span>
              </label>
              {isCriticalRow ? (
                <div className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-600 text-sm bg-slate-50 dark:bg-slate-700/50 text-purple-700 dark:text-purple-300">
                  Major Critical
                  <p className="mt-1 text-xs font-normal text-slate-400 normal-case tracking-normal">
                    Fixed for the critical target row — cannot be changed.
                  </p>
                </div>
              ) : (
                <select value={d.category}
                  onChange={e => { setD(p => ({ ...p, category: e.target.value })); setErrors(p => ({ ...p, category: undefined })); }}
                  className={selectCls('category')}>
                  {isAdd && <option value="">Select category</option>}
                  {CATEGORIES.filter(c => c !== 'Major Critical').map(c => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              )}
              {errors.category && <p className="mt-1 text-xs text-red-500">{errors.category}</p>}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1.5">
                Tracking Source <span className="text-red-500">*</span>
              </label>
              <select value={d.tracking_source}
                onChange={e => { setD(p => ({ ...p, tracking_source: e.target.value })); setErrors(p => ({ ...p, tracking_source: undefined })); }}
                className={selectCls('tracking_source')}>
                {isAdd && <option value="">Select tracking source</option>}
                <option>System</option>
                <option>Manual</option>
                <option>System &amp; Manual</option>
              </select>
              {errors.tracking_source && <p className="mt-1 text-xs text-red-500">{errors.tracking_source}</p>}
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1.5">
                Time Frame <span className="text-red-500">*</span>
              </label>
              <select value={d.time_frame}
                onChange={e => { setD(p => ({ ...p, time_frame: e.target.value })); setErrors(p => ({ ...p, time_frame: undefined })); }}
                className={selectCls('time_frame')}>
                {isAdd && <option value="">Select time frame</option>}
                {['Monthly', 'Quarterly', 'Annual', 'Q1', 'Q2', 'Q3', 'Q4', 'H1', 'H2'].map(o => (
                  <option key={o}>{o}</option>
                ))}
              </select>
              {errors.time_frame && <p className="mt-1 text-xs text-red-500">{errors.time_frame}</p>}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex justify-end gap-3 px-6 py-4 border-t border-slate-100 dark:border-slate-700">
          <button onClick={onClose}
            className="inline-flex items-center gap-2 px-4 py-2 bg-white dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-600 hover:bg-slate-50 transition-colors">
            <X size={14} />Cancel
          </button>
          <button onClick={handleSubmit}
            className="inline-flex items-center gap-2 px-4 py-2 text-white text-sm font-medium rounded-lg transition-colors"
            style={{ backgroundColor: '#892d8f' }}>
            <Check size={14} />{isAdd ? 'Add Objective' : 'Save Changes'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Expandable appraisal panel ──────────────────────────────────────────────
function AppraisalExpandPanel({
  obj, onUpdate,
}: {
  obj:      LLMObjective;
  onUpdate: (updated: AppraisalLogic) => void;
}) {
  const logic = obj.appraisal_logic ?? EMPTY_APPRAISAL;
  const hasAlignment = !!(obj.bsc_kpi || obj.bsc_strategic_objective || obj.los_alignment);

  function updateRating(key: keyof AppraisalLogic, value: string) {
    onUpdate({ ...logic, [key]: value });
  }

  return (
    <div className="px-4 py-4 bg-slate-50/80 dark:bg-slate-800/50 border-t border-slate-100 dark:border-slate-700">
      {hasAlignment && (
        <div className="mb-4 flex items-start gap-2">
          <Info size={14} className="text-slate-400 mt-0.5 flex-shrink-0" />
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 flex-1">
            {obj.bsc_kpi && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-0.5">BSC KPI</p>
                <p className="text-xs text-slate-700 dark:text-slate-200 leading-snug">{obj.bsc_kpi}</p>
              </div>
            )}
            {obj.bsc_strategic_objective && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-0.5">Strategic Objective</p>
                <p className="text-xs text-slate-700 dark:text-slate-200 leading-snug">{obj.bsc_strategic_objective}</p>
              </div>
            )}
            {obj.los_alignment && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-0.5">LOS Alignment</p>
                <p className="text-xs text-slate-700 dark:text-slate-200 leading-snug">{obj.los_alignment}</p>
              </div>
            )}
          </div>
        </div>
      )}

      <div className="flex items-center gap-2 mb-3">
        <Scale size={14} style={{ color: '#892d8f' }} />
        <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
          Appraisal Scale
        </h4>
        <span className="text-[10px] text-slate-400 normal-case tracking-normal">
          — edit rating descriptions below
        </span>
      </div>

      <div className="space-y-2.5">
        {APPRAISAL_RATINGS.map(({ key, label, title, ring, bg, badge }) => (
          <div key={key}
            className={`flex gap-3 rounded-xl border border-slate-200 dark:border-slate-600 ${bg} ring-1 ${ring} p-3 transition-shadow focus-within:ring-2 focus-within:ring-purple-300`}>
            <div className="flex flex-col items-center gap-0.5 flex-shrink-0 w-16 pt-0.5">
              <span className={`inline-flex items-center justify-center w-7 h-7 rounded-full text-xs font-bold ${badge}`}>
                {label}
              </span>
              <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400 text-center leading-tight">
                {title}
              </span>
            </div>
            <textarea
              rows={2}
              value={logic[key]}
              onChange={e => updateRating(key, e.target.value)}
              placeholder={`Describe what a rating of ${label} (${title}) looks like for this objective…`}
              className="flex-1 resize-none rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-700 px-3 py-2 text-xs text-slate-700 dark:text-slate-200 leading-relaxed focus:outline-none focus:ring-2 focus:ring-purple-300 transition-all"
            />
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Saved sets panel (local device only) ────────────────────────────────────
function SavedSetsPanel({
  sets, onLoad, onDelete, onClose,
}: {
  sets:     SavedObjectiveSet[];
  onLoad:   (set: SavedObjectiveSet) => void;
  onDelete: (id: string) => void;
  onClose:  () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(0,0,0,0.5)' }}>
      <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-2xl w-full max-w-lg max-h-[80vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 dark:border-slate-700">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg flex items-center justify-center text-white"
              style={{ backgroundColor: '#892d8f' }}>
              <FolderOpen size={13} />
            </div>
            <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">
              Saved on this device
            </h2>
          </div>
          <button onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-400 hover:text-slate-600 transition-colors">
            <X size={16} />
          </button>
        </div>

        <div className="overflow-y-auto flex-1 px-6 py-4">
          {sets.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-slate-400 text-center py-8">
              Nothing saved yet. Generate objectives, then click "Save & Activate" to keep a copy here.
            </p>
          ) : (
            <div className="space-y-2.5">
              {sets.map(s => (
                <div key={s.id}
                  className="flex items-center justify-between gap-3 p-3 rounded-xl border border-slate-200 dark:border-slate-600 hover:border-purple-200 dark:hover:border-purple-800 transition-colors">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-800 dark:text-slate-100 truncate">
                      {s.meta.job_title} — {s.meta.unit || s.meta.department}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1 mt-0.5">
                      <Clock size={11} />
                      {new Date(s.savedAt).toLocaleString()} · {s.objectives.length} objectives
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <button onClick={() => onLoad(s)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-white transition-colors"
                      style={{ backgroundColor: '#892d8f' }}>
                      Load
                    </button>
                    <button onClick={() => onDelete(s.id)}
                      className="p-1.5 rounded-lg text-slate-300 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors">
                      <Trash size={13} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════════
export default function PerformancePlanning() {
  // Restore the last working draft (if any) synchronously on first render,
  // so a page refresh never silently loses in-progress generation results.
  const initialDraft = loadDraftFromStorage();

  const [division,      setDivision]      = useState(initialDraft?.division ?? '');
  const [department,    setDepartment]    = useState(initialDraft?.department ?? '');
  const [unit,          setUnit]          = useState(initialDraft?.unit ?? '');
  const [jobTitle,      setJobTitle]      = useState(initialDraft?.jobTitle ?? '');
  const [jobGrade,      setJobGrade]      = useState(initialDraft?.jobGrade ?? '');
  const [numObjectives, setNumObjectives] = useState(initialDraft?.numObjectives ?? 5);
  const [generating,    setGenerating]    = useState(false);
  const [genError,      setGenError]      = useState<string | null>(null);
  const [genErrorCode,  setGenErrorCode]  = useState<string | null>(null);
  const [genProgress,   setGenProgress]   = useState<string | null>(null);

  const [currentSet,  setCurrentSet]  = useState<ObjectiveSet | null>(initialDraft?.currentSet ?? null);
  const [employeeProfile, setEmployeeProfile] = useState<EmployeeProfile | null>(initialDraft?.employeeProfile ?? null);
  const [objectives,  setObjectives]  = useState<LLMObjective[]>(initialDraft?.objectives ?? []);
  const [editingRow,  setEditingRow]  = useState<LLMObjective | null>(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [expandedRows, setExpandedRows] = useState<Set<string>>(new Set());

  const [savedSets, setSavedSets] = useState<SavedObjectiveSet[]>(() => loadSavedSets());
  const [showSavedPanel, setShowSavedPanel] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const org = useOrgTree();

  // Auto-save the working draft locally on every change, so nothing is lost
  // on refresh/close. This is separate from the explicit "Saved sets" list.
  useEffect(() => {
    saveDraftToStorage({
      division, department, unit, jobTitle, jobGrade, numObjectives,
      currentSet, employeeProfile, objectives,
    });
  }, [division, department, unit, jobTitle, jobGrade, numObjectives, currentSet, employeeProfile, objectives]);

  const availableDepartments = division   ? org.departments[division] || [] : [];
  const availableUnits       = department ? org.units[department]     || [] : [];
  const jobTitles            = useJobTitles(division, department, unit);
  // Keep a restored or saved title selectable even before its list has loaded.
  const titleOptions = jobTitles.titles.some(t => t.title === jobTitle) || !jobTitle
    ? jobTitles.titles
    : [{ title: jobTitle, grades: [] }, ...jobTitles.titles];

  const selectJobTitle = (title: string) => {
    setJobTitle(title);
    const grades = jobTitles.titles.find(t => t.title === title)?.grades ?? [];
    if (grades.length === 1) setJobGrade(grades[0]);
  };

  const canGenerate = !!(division && department && jobTitle);

  async function handleGenerate(isRegen = false, continueWithoutWorkPlan = false) {
    if (!canGenerate) return;
    setGenerating(true);
    setGenError(null);
    setGenErrorCode(null);
    setGenProgress(null);
    try {
      const { objectives: rows, employeeProfile: profile, warning } = await callAPI(
        division, department, unit, jobTitle, jobGrade, numObjectives,
        (partialRows, partialProfile, progressText) => {
          setEmployeeProfile(partialProfile);
          setObjectives(partialRows);
          setGenProgress(progressText ?? 'Generation in progress...');
        },
        continueWithoutWorkPlan,
      );
      if (rows.length !== numObjectives) {
        throw new Error(
          `Expected ${numObjectives} objectives but received ${rows.length}. Please try again.`,
        );
      }
      if (!isRegen || !currentSet) {
        setCurrentSet({
          id: uid(), division, department, unit, job_title: jobTitle,
          num_objectives: numObjectives, status: 'draft',
          created_at: new Date().toISOString(),
        });
      }
      setEmployeeProfile(profile);
      setObjectives(rows);
      setGenProgress(null);
      setExpandedRows(new Set());
      if (warning) {
        setGenError(warning);
      }
    } catch (err) {
      console.error('Objective generation failed:', err);
      const code = err && typeof err === 'object' && 'code' in err
        ? String((err as { code?: string }).code ?? '')
        : '';
      setGenErrorCode(code || null);
      setGenError(err instanceof Error ? err.message : 'We could not generate objectives this time. Please try again.');
    } finally {
      setGenerating(false);
    }
  }

  function saveEdit(updated: LLMObjective) {
    setObjectives(prev => prev.map(o => o.id === updated.id ? updated : o));
    setEditingRow(null);
  }

  function deleteRow(id: string) {
    setObjectives(prev => prev.filter(o => o.id !== id));
  }

  function saveAdd(row: LLMObjective) {
    setObjectives(prev => [...prev, row]);
    setShowAddModal(false);
  }

  function toggleExpand(id: string) {
    setExpandedRows(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function updateAppraisal(id: string, appraisal_logic: AppraisalLogic) {
    setObjectives(prev => prev.map(o =>
      o.id === id ? { ...o, appraisal_logic } : o,
    ));
  }

  function openAddModal() {
    if (!currentSet) return;
    setShowAddModal(true);
  }

  // Persist the current set to the local "Saved sets" list (separate from
  // the auto-saved working draft) and mark it active.
  function handleSaveActivate() {
    if (!currentSet) return;
    const updatedMeta: ObjectiveSet = { ...currentSet, status: 'active' };
    setCurrentSet(updatedMeta);

    const saved: SavedObjectiveSet = {
      id: updatedMeta.id,
      meta: updatedMeta,
      employeeProfile,
      objectives,
      savedAt: new Date().toISOString(),
    };
    setSavedSets(upsertSavedSet(saved));
    setJustSaved(true);
    setTimeout(() => setJustSaved(false), 2500);
  }

  // Reopen a previously saved set from this device.
  function handleLoadSavedSet(set: SavedObjectiveSet) {
    setCurrentSet(set.meta);
    setEmployeeProfile(set.employeeProfile);
    setObjectives(set.objectives);
    setDivision(set.meta.division);
    setDepartment(set.meta.department);
    setUnit(set.meta.unit);
    setJobTitle(set.meta.job_title);
    setNumObjectives(set.meta.num_objectives);
    setExpandedRows(new Set());
    setGenError(null);
    setShowSavedPanel(false);
  }

  function handleDeleteSavedSet(id: string) {
    setSavedSets(removeSavedSet(id));
  }

  // Start a fresh session: clears the on-screen table AND the auto-saved
  // draft, so the old draft doesn't reappear on the next visit.
  function handleNewSession() {
    setCurrentSet(null);
    setEmployeeProfile(null);
    setObjectives([]);
    setExpandedRows(new Set());
    setGenError(null);
    setGenProgress(null);
    clearDraftStorage();
  }

  const totalWeight = objectives.reduce((s, o) => s + o.weight_percent, 0);
  const weightOk    = Math.abs(totalWeight - 100) <= 1;
  const editingIndex = editingRow ? objectives.findIndex(o => o.id === editingRow.id) : -1;

  return (
    <Layout title="Performance Planning"
      subtitle="Generate AI-powered objectives aligned to your role and department">

      {/* ── Config panel ──────────────────────────────────────────────────── */}
      <div className="card p-6 mb-6">
        <div className="flex items-center justify-between mb-5">
          <div className="flex items-center gap-2">
            <Sparkles size={18} style={{ color: '#892d8f' }} />
            <h2 className="text-base font-semibold text-slate-800 dark:text-slate-100">
              Configure Objective Generation
            </h2>
          </div>
          <div className="flex items-center gap-2">
            {(objectives.length > 0 || currentSet) && (
              <button onClick={handleNewSession}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors">
                <Plus size={13} className="rotate-45" />New session
              </button>
            )}
            <button onClick={() => setShowSavedPanel(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 rounded-lg border border-slate-200 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors">
              <FolderOpen size={13} />Saved{savedSets.length > 0 ? ` (${savedSets.length})` : ''}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-4">
          {/* Division */}
          <div>
            <label className="label">Division</label>
            <div className="relative">
              <select value={division}
                onChange={e => { setDivision(e.target.value); setDepartment(''); setUnit(''); setJobTitle(''); }}
                className="select-field pr-8">
                <option value="">Select division</option>
                {org.divisions.map(d => <option key={d} value={d}>{d}</option>)}
              </select>
              <ChevronDown size={14} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
            </div>
          </div>
          {/* Department */}
          <div>
            <label className="label">Department</label>
            <div className="relative">
              <select value={department} disabled={!division}
                onChange={e => { setDepartment(e.target.value); setUnit(''); setJobTitle(''); }}
                className="select-field pr-8 disabled:opacity-50">
                <option value="">Select department</option>
                {availableDepartments.map(d => <option key={d} value={d}>{d}</option>)}
              </select>
              <ChevronDown size={14} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
            </div>
          </div>
          {/* Unit */}
          <div>
            <label className="label">Unit </label>
            <div className="relative">
              <select value={unit} disabled={!department}
                onChange={e => { setUnit(e.target.value); setJobTitle(''); }}
                className="select-field pr-8 disabled:opacity-50">
                <option value="">Select unit</option>
                {availableUnits.map(u => <option key={u} value={u}>{u}</option>)}
              </select>
              <ChevronDown size={14} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
            </div>
          </div>
          {/* Job Title */}
          <div>
            <label className="label">Job Title</label>
            <div className="relative">
              <select value={jobTitle} disabled={!department || jobTitles.loading}
                onChange={e => selectJobTitle(e.target.value)}
                className="select-field pr-8 disabled:opacity-50">
                <option value="">
                  {!department ? 'Select title'
                    : jobTitles.loading ? 'Loading…'
                    : titleOptions.length ? 'Select title'
                    : unit ? 'No JD uploaded for this unit' : 'No department-level JD — pick a unit'}
                </option>
                {titleOptions.map(t => <option key={t.title} value={t.title}>{t.title}</option>)}
              </select>
              <ChevronDown size={14} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
            </div>
          </div>
        </div>

        <div className="flex items-end gap-4 flex-wrap">
          {/* Job Grade */}
          <div>
            <label className="label">Job Grade <span className="text-slate-400 normal-case font-normal">(optional)</span></label>
            <input type="text" value={jobGrade} onChange={e => setJobGrade(e.target.value)}
              placeholder="e.g. 13" className="select-field w-28" />
          </div>
          {/* Num Objectives */}
          <div>
            <label className="label">No. of Objectives</label>
            <div className="flex items-center border border-slate-200 dark:border-slate-600 rounded-lg overflow-hidden bg-white dark:bg-slate-700 h-[42px]">
              <input type="number" min={2} max={10} value={numObjectives}
                onChange={e => { const v = parseInt(e.target.value); if (!isNaN(v)) setNumObjectives(Math.min(10, Math.max(2, v))); }}
                className="w-16 px-3 text-sm font-semibold text-slate-800 dark:text-slate-100 bg-transparent focus:outline-none" />
              <div className="flex flex-col h-full border-l border-slate-200 dark:border-slate-600">
                <button onClick={() => setNumObjectives(n => Math.min(10, n + 1))} disabled={numObjectives >= 10}
                  className="flex-1 w-8 flex items-center justify-center text-slate-500 hover:text-purple-600 disabled:opacity-30 border-b border-slate-200 text-xs font-bold">+</button>
                <button onClick={() => setNumObjectives(n => Math.max(2, n - 1))} disabled={numObjectives <= 2}
                  className="flex-1 w-8 flex items-center justify-center text-slate-500 hover:text-purple-600 disabled:opacity-30 text-xs font-bold">−</button>
              </div>
            </div>
          </div>
          {/* Generate */}
          <div className="flex items-center gap-3 pb-0.5">
            <button onClick={() => handleGenerate(false)} disabled={!canGenerate || generating}
              className="btn-primary">
              {generating
                ? <><svg className="animate-spin w-4 h-4" viewBox="0 0 24 24" fill="none">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"/>
                    </svg>Generating...</>
                : <><Sparkles size={16}/>Generate Objectives</>}
            </button>
            {!canGenerate && (
              <p className="text-sm text-slate-400">Fill in Division, Department, and Job Title first</p>
            )}
            {generating && genProgress && (
              <p className="text-sm text-slate-500 dark:text-slate-300">{genProgress}</p>
            )}
          </div>
        </div>

        {genError && (
          <div className="mt-4 flex items-center justify-between gap-4 p-4 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg">
            <div className="flex items-start gap-2 text-sm text-amber-800 dark:text-amber-200">
              <AlertCircle size={16} className="flex-shrink-0 mt-0.5" />
              <span>{genError}</span>
            </div>
            <button
              onClick={() => handleGenerate(objectives.length > 0, genErrorCode === 'work_plan_missing')}
              disabled={generating || !canGenerate}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white rounded-lg transition-colors flex-shrink-0 disabled:opacity-50"
              style={{ backgroundColor: '#892d8f' }}>
              <RefreshCw size={14} className={generating ? 'animate-spin' : ''} />
              {genErrorCode === 'work_plan_missing' ? 'Continue' : 'Retry'}
            </button>
          </div>
        )}

        {employeeProfile?.grade_band && (
          <div className="mt-4 flex items-center gap-3 p-3 rounded-lg border border-purple-100 dark:border-purple-800/40 bg-purple-50/60 dark:bg-purple-900/15">
            <div className="w-8 h-8 rounded-lg flex items-center justify-center text-white flex-shrink-0"
              style={{ backgroundColor: '#892d8f' }}>
              <Scale size={14} />
            </div>
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Resolved Grade Band</p>
              <p className="text-sm font-semibold text-purple-800 dark:text-purple-200">
                {formatGradeBand(employeeProfile.grade_band)}
                {employeeProfile.job_grade != null && (
                  <span className="ml-2 text-xs font-normal text-slate-500 dark:text-slate-400">
                    (JG-{employeeProfile.job_grade})
                  </span>
                )}
              </p>
            </div>
          </div>
        )}
      </div>

      {/* ── Results table ─────────────────────────────────────────────────── */}
      {objectives.length > 0 && (
        <div>
          {/* Toolbar */}
          <div className="flex items-center justify-between mb-3 flex-wrap gap-3">
            <div className="flex items-center gap-3 flex-wrap">
              <h2 className="text-base font-semibold text-slate-800 dark:text-slate-100">Generated Objectives</h2>
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-purple-100 text-purple-700">
                {objectives.length} objectives
              </span>
              <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${weightOk ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700'}`}>
                Total weight: {totalWeight}% {weightOk ? '✓' : '⚠ should be 100%'}
              </span>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <button onClick={() => handleGenerate(true)} disabled={generating}
                className="inline-flex items-center gap-2 px-4 py-2 bg-white dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-600 hover:bg-slate-50 transition-colors disabled:opacity-50">
                <RefreshCw size={14} className={generating ? 'animate-spin' : ''}/>Regenerate
              </button>
              <button onClick={openAddModal}
                className="inline-flex items-center gap-2 px-4 py-2 bg-white dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-600 hover:bg-slate-50 transition-colors">
                <Plus size={14}/>Add Row
              </button>
              <button onClick={() => downloadCSV(objectives, currentSet, employeeProfile)}
                className="inline-flex items-center gap-2 px-4 py-2 bg-white dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-600 hover:bg-slate-50 transition-colors">
                <Download size={14}/>CSV
              </button>
              <button onClick={() => downloadJSON(objectives, currentSet, employeeProfile)}
                className="inline-flex items-center gap-2 px-4 py-2 bg-white dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-600 hover:bg-slate-50 transition-colors">
                <Download size={14}/>JSON
              </button>
              <button
                onClick={handleSaveActivate}
                className="inline-flex items-center gap-2 px-4 py-2 text-white text-sm font-medium rounded-lg transition-colors"
                style={{ backgroundColor: '#892d8f' }}>
                {justSaved ? <Check size={14}/> : <Save size={14}/>}
                {justSaved ? 'Saved' : 'Save & Activate'}
              </button>
            </div>
          </div>

          {/* Table */}
          <div className="card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm" style={{ minWidth: '960px' }}>
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-700/50 border-b border-slate-200 dark:border-slate-700">
                    {[
                      { label: '',          cls: 'w-8'   },
                      { label: '#',         cls: 'w-10'  },
                      { label: 'Objective', cls: 'w-72'  },
                      { label: 'Measure',   cls: 'w-24'  },
                      { label: 'Target',    cls: 'w-52'  },
                      { label: 'Weight (%)',cls: 'w-28'  },
                      { label: 'Category',  cls: 'w-36'  },
                      { label: 'Actions',   cls: 'w-24'  },
                    ].map(c => (
                      <th key={c.label || 'expand'}
                        className={`text-left px-4 py-3 text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider whitespace-nowrap ${c.cls}`}>
                        {c.label}
                      </th>
                    ))}
                  </tr>
                </thead>

                <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                  {objectives.map((obj, idx) => {
                    const isExpanded = expandedRows.has(obj.id);
                    const hasAppraisal = !!obj.appraisal_logic;
                    return (
                    <Fragment key={obj.id}>
                    <tr
                      className="hover:bg-slate-50 dark:hover:bg-slate-700/40 transition-colors group align-top">

                      {/* Expand toggle */}
                      <td className="px-2 py-3.5">
                        <button
                          onClick={() => toggleExpand(obj.id)}
                          title={isExpanded ? 'Collapse appraisal scale' : 'Expand appraisal scale'}
                          className={`p-1.5 rounded-lg transition-all ${
                            isExpanded
                              ? 'bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300'
                              : 'text-slate-400 hover:text-purple-600 hover:bg-purple-50 dark:hover:bg-purple-900/20'
                          }`}>
                          <ChevronRight size={16}
                            className={`transition-transform duration-200 ${isExpanded ? 'rotate-90' : ''}`} />
                        </button>
                      </td>

                      {/* # */}
                      <td className="px-4 py-3.5">
                        <div className="w-6 h-6 rounded-md flex items-center justify-center text-white text-xs font-bold"
                          style={{ backgroundColor: '#892d8f' }}>
                          {idx + 1}
                        </div>
                      </td>

                      {/* Objective */}
                      <td className="px-4 py-3.5">
                        <p className="text-sm font-medium text-slate-800 dark:text-slate-100 leading-snug">
                          {obj.objective}
                        </p>
                        {idx === 0 && (
                          <span className="mt-1.5 inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-purple-100 text-purple-700">
                            📌 Critical Target
                          </span>
                        )}
                        {hasAppraisal && !isExpanded && (
                          <button
                            onClick={() => toggleExpand(obj.id)}
                            className="mt-1.5 inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium text-purple-600 hover:bg-purple-50 dark:hover:bg-purple-900/20 transition-colors">
                            <Scale size={10} /> View appraisal scale
                          </button>
                        )}
                      </td>

                      {/* Measure */}
                      <td className="px-4 py-3.5">
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {obj.measure}
                        </span>
                      </td>

                      {/* Target */}
                      <td className="px-4 py-3.5">
                        <p className="text-sm text-slate-700 dark:text-slate-200 leading-snug">{obj.target}</p>
                      </td>

                      {/* Weight */}
                      <td className="px-4 py-3.5">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-bold text-slate-800 dark:text-slate-100 w-10">
                            {obj.weight_percent}%
                          </span>
                          <div className="flex-1 h-2 bg-slate-100 dark:bg-slate-700 rounded-full overflow-hidden w-10">
                            <div className="h-full rounded-full"
                              style={{ width: `${Math.min(100, obj.weight_percent)}%`, backgroundColor: '#892d8f' }} />
                          </div>
                        </div>
                      </td>

                      {/* Category */}
                      <td className="px-4 py-3.5">
                        <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium whitespace-nowrap ${categoryBadgeCls(obj.category)}`}>
                          {obj.category}
                        </span>
                      </td>

                      {/* Actions */}
                      <td className="px-4 py-3.5">
                        <div className="flex items-center gap-1.5">
                          <button onClick={() => setEditingRow(obj)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-white transition-colors"
                            style={{ backgroundColor: '#892d8f' }}>
                            <Edit2 size={11}/>Edit
                          </button>
                          <button onClick={() => deleteRow(obj.id)}
                            className="p-1.5 rounded-lg text-slate-300 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors">
                            <Trash2 size={13}/>
                          </button>
                        </div>
                      </td>
                    </tr>

                    {isExpanded && (
                      <tr>
                        <td colSpan={8} className="p-0">
                          <AppraisalExpandPanel
                            obj={obj}
                            onUpdate={logic => updateAppraisal(obj.id, logic)}
                          />
                        </td>
                      </tr>
                    )}
                    </Fragment>
                    );
                  })}
                </tbody>

                {/* Total weight footer */}
                <tfoot>
                  <tr className="bg-slate-50 dark:bg-slate-700/30 border-t-2 border-slate-200 dark:border-slate-600">
                    <td className="px-4 py-3" colSpan={5}>
                      <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Total Weight</span>
                    </td>
                    <td className="px-4 py-3">
                      <span className={`text-sm font-bold ${weightOk ? 'text-green-600' : 'text-amber-600'}`}>
                        {totalWeight}% {weightOk ? '✓' : '⚠'}
                      </span>
                    </td>
                    <td colSpan={2}/>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Empty state */}
      {objectives.length === 0 && !generating && (
        <div className="card p-12 text-center">
          <div className="w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4"
            style={{ backgroundColor: 'rgba(137,45,143,0.08)' }}>
            <Target size={28} style={{ color: '#892d8f' }} />
          </div>
          <h3 className="text-base font-semibold text-slate-800 dark:text-slate-100 mb-2">
            {genError ? 'Generation Unsuccessful' : 'No Objectives Generated Yet'}
          </h3>
          <p className="text-sm text-slate-500 max-w-sm mx-auto">
            {genError
              ? genError
              : 'Select your division, department, job title, and number of objectives, then click "Generate Objectives".'}
          </p>
        </div>
      )}

      {/* Add / Edit modals */}
      {showAddModal && (
        <ObjectiveFormModal
          mode="add"
          onSave={saveAdd}
          onClose={() => setShowAddModal(false)}
        />
      )}
      {editingRow && (
        <ObjectiveFormModal
          mode="edit"
          row={editingRow}
          isCriticalRow={editingIndex === 0}
          onSave={saveEdit}
          onClose={() => setEditingRow(null)}
        />
      )}
      {showSavedPanel && (
        <SavedSetsPanel
          sets={savedSets}
          onLoad={handleLoadSavedSet}
          onDelete={handleDeleteSavedSet}
          onClose={() => setShowSavedPanel(false)}
        />
      )}
    </Layout>
  );
}
