import { invoke, router, view } from '@forge/bridge';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react';

type Dict = Record<string, unknown>;
type Notice = { kind: 'success' | 'error' | 'info'; text: string };
type FffImpact = {
  form: boolean;
  fit: boolean;
  function: boolean;
  safetyCritical: boolean;
  sterilizationImpact: boolean;
};
type ChangeReason =
  | 'COMPONENT_OBSOLESCENCE'
  | 'REGULATORY_MANDATE'
  | 'CAPA_DEFECT_FIX'
  | 'COST_REDUCTION'
  | 'FIRMWARE_SECURITY_PATCH';
type SignoffRole = 'DESIGN_AUTHORITY' | 'MANUFACTURING' | 'PROCUREMENT' | 'QUALITY_REGULATORY';
type SignoffDecision = 'APPROVED' | 'CHANGES_REQUESTED';
type Disposition = 'USE_AS_IS' | 'REWORK' | 'SCRAP' | 'UNDECIDED';
type FffField = keyof FffImpact;
type FffAnswer = '' | 'YES' | 'NO';
type LinkedSopPage = { pageId: string; title: string; webUrl?: string; lastVerifiedRevision?: string };
type BomNode = {
  sourceIssueKey: string;
  partId: string;
  name: string;
  revision: string;
  category: string;
  regulatoryProfile: string;
  unitCostUsd: number;
  reworkUnitCostUsd: number;
  stockOnHand: number;
  nonCancelablePoQty: number;
  parentPartIds: string[];
  linkedSopPages: LinkedSopPage[];
  ownerTeam: string;
  supplierName?: string;
};
type BomNodeInput = Omit<BomNode, 'sourceIssueKey'>;
type BomNodeFormValues = Record<keyof BomNodeInput | 'issueKey', string>;
const CHANGE_REASONS: ChangeReason[] = [
  'COMPONENT_OBSOLESCENCE',
  'REGULATORY_MANDATE',
  'CAPA_DEFECT_FIX',
  'COST_REDUCTION',
  'FIRMWARE_SECURITY_PATCH',
];
const SIGNOFF_ROLES: SignoffRole[] = [
  'DESIGN_AUTHORITY',
  'MANUFACTURING',
  'PROCUREMENT',
  'QUALITY_REGULATORY',
];
const SIGNOFF_DECISIONS: SignoffDecision[] = ['APPROVED', 'CHANGES_REQUESTED'];
const FFF_FIELDS: Array<{ key: FffField; label: string }> = [
  { key: 'form', label: 'Form' },
  { key: 'fit', label: 'Fit' },
  { key: 'function', label: 'Function' },
  { key: 'safetyCritical', label: 'Safety critical' },
  { key: 'sterilizationImpact', label: 'Sterilization impact' },
];
const BOM_CATEGORIES = ['COMPONENT', 'FIRMWARE', 'PCB_ASSEMBLY', 'SUB_ASSEMBLY', 'FINISHED_DEVICE'];
const REGULATORY_PROFILES = ['FDA_CLASS_II_QMSR', 'FDA_CLASS_III_PMA', 'ISO_13485_CRITICAL', 'IATF_16949_PPAP_L3', 'STANDARD_COMMERCIAL'];
const DISPOSITIONS: Disposition[] = ['USE_AS_IS', 'REWORK', 'SCRAP', 'UNDECIDED'];
type PanelContext = {
  issueKey?: string;
  projectKey?: string;
  moduleKey?: string;
  theme?: { colorMode?: string };
  extension?: {
    issue?: { key?: string };
    project?: { key?: string };
    content?: { id?: string };
    type?: string;
    moduleKey?: string;
  };
};
type SopGovernance = {
  parts: Array<{ partId: string; name: string; issueKey: string }>;
  ecos: Array<{ issueKey: string; title: string; acknowledged: boolean }>;
};
type Eco = {
  id: string;
  issueKey: string;
  title: string;
  status: string;
  product: string;
  parts: string[];
  inventoryExposure: string;
  affectedUnits: string;
  owner: string;
  updated: string;
  changeReason: string;
  fffImpact: FffImpact;
  dispositions: Record<string, string>;
  blockers: string[];
  readiness: number | null;
  signoffs: Array<{ role: string; name: string; status: string; date?: string }>;
  sops: Array<{ id: string; title: string; revision: string; acknowledged: boolean }>;
  impactedParts: Array<{ partId: string; depth: number }>;
  regulatoryTriggers: Array<{ id: string; standard: string; reason: string }>;
  dhfPacketUrl: string;
};
type DashboardData = {
  ecos: Eco[];
  bomNodes: BomNode[];
  kpis: { open: string; blocked: string; ready: string; parts: string };
  setupMessage: string;
  contextSource: string;
  graphWarning: string;
};

const emptyData: DashboardData = {
  ecos: [],
  bomNodes: [],
  kpis: { open: '0', blocked: '0', ready: '0', parts: '0' },
  setupMessage: '',
  contextSource: '',
  graphWarning: '',
};
const emptyBomValues: BomNodeFormValues = {
  issueKey: '',
  partId: '',
  name: '',
  revision: '',
  category: '',
  regulatoryProfile: '',
  unitCostUsd: '',
  reworkUnitCostUsd: '',
  stockOnHand: '',
  nonCancelablePoQty: '',
  parentPartIds: '',
  linkedSopPages: '',
  ownerTeam: '',
  supplierName: '',
};
const emptyFffAnswers: Record<FffField, FffAnswer> = {
  form: '',
  fit: '',
  function: '',
  safetyCritical: '',
  sterilizationImpact: '',
};

const asObject = (value: unknown): Dict =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Dict) : {};
const text = (value: unknown, fallback = ''): string =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : fallback;
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const pick = (source: Dict, ...keys: string[]): unknown => {
  for (const key of keys) if (source[key] !== undefined && source[key] !== null) return source[key];
  return undefined;
};

function normalizeFffImpact(value: unknown): FffImpact {
  let raw = asObject(value);
  if (typeof value === 'string') {
    try {
      raw = asObject(JSON.parse(value));
    } catch {
      raw = {};
    }
  }
  return {
    form: raw.form === true,
    fit: raw.fit === true,
    function: raw.function === true,
    safetyCritical: raw.safetyCritical === true,
    sterilizationImpact: raw.sterilizationImpact === true,
  };
}

function formatUsd(value: string): string {
  const amount = Number(value);
  return Number.isFinite(amount)
    ? new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(amount)
    : `USD ${value}`;
}

function formatDate(value: string): string {
  // Jira sends offsets as -0500, which Safari only parses as -05:00.
  const date = new Date(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isNaN(date.getTime())
    ? value || '—'
    : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function normalizeEco(value: unknown): Eco | null {
  const raw = asObject(value);
  const ecoId = pick(raw, 'issueKey', 'ecoKey', 'ecoId', 'id', 'key');
  if (ecoId === undefined || ecoId === null || text(ecoId).trim() === '') return null;
  const id = text(ecoId);
  const rawParts = list(pick(raw, 'affectedParts', 'parts'));
  const rawBlockers = list(pick(raw, 'blockers', 'releaseBlockers'));
  const rawSignoffs = list(pick(raw, 'signoffs', 'approvals'));
  const rawSops = list(pick(raw, 'sops', 'affectedSops'));
  const rawDisposition = asObject(pick(raw, 'dispositions', 'inventoryDispositions'));
  const parts = rawParts
    .map((part) => (typeof part === 'string' ? part : text(pick(asObject(part), 'partNumber', 'id', 'key'))))
    .filter((part) => part.trim() !== '');
  const product = text(pick(raw, 'product', 'productName', 'assembly'));
  return {
    id,
    issueKey: text(pick(raw, 'issueKey', 'ecoKey', 'ecoId', 'id', 'key')),
    title: text(pick(raw, 'title', 'summary', 'changeTitle')),
    status: text(pick(raw, 'status', 'state')),
    product,
    parts,
    inventoryExposure: text(pick(raw, 'inventoryExposure', 'impact')),
    affectedUnits: text(pick(raw, 'affectedUnits')),
    owner: text(pick(raw, 'owner', 'assignee')),
    updated: text(pick(raw, 'updatedAt', 'updated')),
    changeReason: text(pick(raw, 'changeReason', 'reason')),
    fffImpact: normalizeFffImpact(pick(raw, 'fffImpact', 'fitFormFunctionImpact')),
    dispositions: Object.keys(rawDisposition).length
      ? Object.fromEntries(Object.entries(rawDisposition).map(([key, item]) => [key, text(item)]))
      : {},
    blockers: rawBlockers.map((item) => text(item)).filter((item) => item.trim() !== ''),
    readiness: (() => {
      const value = pick(raw, 'readiness', 'readinessPercent', 'completionPercent');
      if (value === undefined) return null;
      const readiness = Number(value);
      return Number.isFinite(readiness) ? readiness : null;
    })(),
    signoffs: rawSignoffs
      .map((item) => {
          const signoff = asObject(item);
          return {
            role: text(pick(signoff, 'role', 'type')),
            name: text(pick(signoff, 'name', 'user', 'actor')),
            status: text(pick(signoff, 'status', 'decision')),
            date: text(pick(signoff, 'date', 'createdAt')),
          };
        })
      .filter((signoff) => Boolean(signoff.role || signoff.name || signoff.status)),
    sops: rawSops
      .map((item) => {
          const sop = asObject(item);
          return {
            id: text(pick(sop, 'id', 'key', 'sopId')),
            title: text(pick(sop, 'title', 'name')),
            revision: text(pick(sop, 'revision', 'version')),
            acknowledged: Boolean(pick(sop, 'acknowledged', 'isAcknowledged')),
          };
        })
      .filter((sop) => Boolean(sop.id)),
    impactedParts: list(raw.impactedParts)
      .map(asObject)
      .map((item) => ({ partId: text(item.partId), depth: Number(item.depth) || 0 }))
      .filter((item) => Boolean(item.partId)),
    regulatoryTriggers: list(raw.regulatoryTriggers)
      .map(asObject)
      .map((item) => ({ id: text(item.id), standard: text(item.standard), reason: text(item.reason) })),
    dhfPacketUrl: text(raw.dhfPacketUrl),
  };
}

function normalizeBomNode(value: unknown): BomNode | null {
  const raw = asObject(value);
  const strings = ['sourceIssueKey', 'partId', 'name', 'revision', 'category', 'regulatoryProfile', 'ownerTeam'];
  const numbers = ['unitCostUsd', 'reworkUnitCostUsd', 'stockOnHand', 'nonCancelablePoQty'];
  if (strings.some((key) => typeof raw[key] !== 'string' || !String(raw[key]).trim()) ||
      numbers.some((key) => typeof raw[key] !== 'number' || !Number.isFinite(raw[key]) || Number(raw[key]) < 0) ||
      !Array.isArray(raw.parentPartIds) || !raw.parentPartIds.every((item) => typeof item === 'string') ||
      !Array.isArray(raw.linkedSopPages)) return null;
  const linkedSopPages = raw.linkedSopPages.map((item) => {
    const page = asObject(item);
    if (typeof page.pageId !== 'string' || !page.pageId.trim() || typeof page.title !== 'string' || !page.title.trim()) return null;
    return {
      pageId: page.pageId.trim(),
      title: page.title.trim(),
      ...(typeof page.webUrl === 'string' ? { webUrl: page.webUrl.trim() } : {}),
      ...(typeof page.lastVerifiedRevision === 'string' ? { lastVerifiedRevision: page.lastVerifiedRevision.trim() } : {}),
    };
  });
  if (linkedSopPages.some((page) => page === null)) return null;
  return {
    sourceIssueKey: text(raw.sourceIssueKey),
    partId: text(raw.partId),
    name: text(raw.name),
    revision: text(raw.revision),
    category: text(raw.category),
    regulatoryProfile: text(raw.regulatoryProfile),
    unitCostUsd: Number(raw.unitCostUsd),
    reworkUnitCostUsd: Number(raw.reworkUnitCostUsd),
    stockOnHand: Number(raw.stockOnHand),
    nonCancelablePoQty: Number(raw.nonCancelablePoQty),
    parentPartIds: raw.parentPartIds as string[],
    linkedSopPages: linkedSopPages as LinkedSopPage[],
    ownerTeam: text(raw.ownerTeam),
    ...(typeof raw.supplierName === 'string' ? { supplierName: raw.supplierName } : {}),
  };
}

function normalizeDashboard(result: unknown): DashboardData {
  const raw = asObject(result);
  const rawEcos = list(pick(raw, 'ecos', 'ecosList', 'engineeringChanges', 'items'));
  const rawBomNodes = list(raw.bomNodes);
  const rawKpis = asObject(pick(raw, 'kpis', 'summary', 'metrics'));
  return {
    ecos: rawEcos.map(normalizeEco).filter((eco): eco is Eco => eco !== null),
    bomNodes: rawBomNodes.map(normalizeBomNode).filter((node): node is BomNode => node !== null),
    kpis: {
      open: text(pick(rawKpis, 'open', 'openEcos', 'totalOpen'), String(rawEcos.length)),
      blocked: text(pick(rawKpis, 'blocked', 'blockedEcos'), String(rawEcos.filter((item) => list(asObject(item).blockers).length).length)),
      ready: text(pick(rawKpis, 'ready', 'readyToRelease'), '0'),
      parts: text(pick(rawKpis, 'parts', 'impactedParts'), '—'),
    },
    setupMessage: text(asObject(raw.dataSetup).message),
    contextSource: text(raw.contextSource),
    graphWarning: text(raw.graphWarning),
  };
}

const BOM_FIELD_LABELS: Partial<Record<keyof BomNodeInput, string>> = {
  partId: 'Part ID',
  name: 'Name',
  revision: 'Revision',
  category: 'Category',
  regulatoryProfile: 'Regulatory profile',
  ownerTeam: 'Owner team',
  unitCostUsd: 'Unit cost',
  reworkUnitCostUsd: 'Rework unit cost',
  stockOnHand: 'Stock on hand',
  nonCancelablePoQty: 'Non-cancelable PO quantity',
};

function parseBomNodeForm(values: BomNodeFormValues): { node?: BomNodeInput; errors: string[] } {
  const errors: string[] = [];
  const requiredTextFields: Array<keyof BomNodeInput> = [
    'partId', 'name', 'revision', 'category', 'regulatoryProfile', 'ownerTeam',
  ];
  for (const field of requiredTextFields) {
    if (!values[field].trim()) errors.push(`${BOM_FIELD_LABELS[field] ?? field} is required.`);
  }
  if (!values.issueKey.trim()) errors.push('Jira issue key is required.');
  else if (!/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(values.issueKey.trim())) errors.push('Enter a valid Jira issue key.');
  if (values.category && !BOM_CATEGORIES.includes(values.category)) errors.push('Select a supported BOM category.');
  if (values.regulatoryProfile && !REGULATORY_PROFILES.includes(values.regulatoryProfile)) errors.push('Select a supported regulatory profile.');

  const parseNumber = (field: keyof BomNodeInput): number => {
    const raw = values[field].trim();
    const number = raw === '' ? Number.NaN : Number(raw);
    if (!Number.isFinite(number) || number < 0) {
      errors.push(`${BOM_FIELD_LABELS[field] ?? field} must be zero or more.`);
    }
    return number;
  };
  const unitCostUsd = parseNumber('unitCostUsd');
  const reworkUnitCostUsd = parseNumber('reworkUnitCostUsd');
  const stockOnHand = parseNumber('stockOnHand');
  const nonCancelablePoQty = parseNumber('nonCancelablePoQty');
  const parentPartIds = [...new Set(values.parentPartIds.split(/[,\n]/).map((item) => item.trim()).filter(Boolean))];
  const linkedSopPages = values.linkedSopPages.split('\n').map((line) => line.trim()).filter(Boolean)
    .flatMap((line): LinkedSopPage[] => {
      const match = /^(\d+)\s*[,|]\s*(.+)$/.exec(line);
      if (match?.[1] && match[2]) return [{ pageId: match[1], title: match[2].trim() }];
      errors.push(`SOP line “${line}” must be a numeric page ID, a comma, then the title.`);
      return [];
    });
  if (errors.length) return { errors };
  return {
    errors,
    node: {
      partId: values.partId.trim(),
      name: values.name.trim(),
      revision: values.revision.trim(),
      category: values.category,
      regulatoryProfile: values.regulatoryProfile,
      unitCostUsd,
      reworkUnitCostUsd,
      stockOnHand,
      nonCancelablePoQty,
      parentPartIds,
      linkedSopPages,
      ownerTeam: values.ownerTeam.trim(),
      ...(values.supplierName.trim() ? { supplierName: values.supplierName.trim() } : {}),
    },
  };
}

async function call<T>(endpoint: string, payload?: Dict): Promise<T> {
  const result = await invoke<T>(endpoint, payload);
  const failure = asObject(result).errorMessage;
  if (typeof failure === 'string') throw new Error(failure);
  return result;
}

function App() {
  const [context, setContext] = useState<PanelContext>({});
  const loadRequestId = useRef(0);
  const [data, setData] = useState<DashboardData>(emptyData);
  const [selectedId, setSelectedId] = useState('');
  const [loading, setLoading] = useState(true);
  const [contextReady, setContextReady] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [search, setSearch] = useState('');
  const [bomValues, setBomValues] = useState<BomNodeFormValues>(emptyBomValues);
  const [bomErrors, setBomErrors] = useState<string[]>([]);
  const [ecoReason, setEcoReason] = useState<ChangeReason | ''>('');
  const [affectedPartIds, setAffectedPartIds] = useState<string[]>([]);
  const [ecoFffAnswers, setEcoFffAnswers] = useState<Record<FffField, FffAnswer>>(emptyFffAnswers);
  const [ecoDispositions, setEcoDispositions] = useState<Record<string, Disposition | ''>>({});
  const [ecoErrors, setEcoErrors] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  const [fffImpact, setFffImpact] = useState<FffImpact | null>(null);
  const [selectedNode, setSelectedNode] = useState('');
  const [dispositionDraft, setDispositionDraft] = useState<Record<string, string>>({});
  const [spaceKey, setSpaceKey] = useState('');
  const [packetMarkdown, setPacketMarkdown] = useState('');
  const [governance, setGovernance] = useState<SopGovernance | null>(null);
  const [removeKey, setRemoveKey] = useState('');
  const [signoffRole, setSignoffRole] = useState<SignoffRole | ''>('');
  const [signoffDecision, setSignoffDecision] = useState<SignoffDecision | ''>('');
  const [signoffComment, setSignoffComment] = useState('');
  const [theme, setTheme] = useState('light');

  const isByline = context.moduleKey?.toLowerCase().includes('byline') ||
    context.extension?.type === 'confluence:contentBylineItem';
  const pageId = context.extension?.content?.id;
  const isIssuePanel = Boolean(context.issueKey) || context.moduleKey?.toLowerCase().includes('issuepanel');
  const issueEco = useMemo(
    () => data.ecos.find((eco) => eco.issueKey.toUpperCase() === context.issueKey?.toUpperCase()),
    [context.issueKey, data.ecos],
  );
  const selectedEco = isIssuePanel
    ? issueEco
    : data.ecos.find((eco) => eco.id === selectedId) ?? data.ecos[0];
  const visibleEcos = useMemo(
    () => data.ecos.filter((eco) => `${eco.id} ${eco.title} ${eco.product}`.toLowerCase().includes(search.toLowerCase())),
    [data.ecos, search],
  );

  const loadData = useCallback(async (): Promise<boolean> => {
    const requestId = ++loadRequestId.current;
    setLoading(true);
    try {
      const result = await call<unknown>('get-control-tower', {
        issueKey: context.issueKey,
        projectKey: context.projectKey,
      });
      if (requestId !== loadRequestId.current) return false;
      const next = normalizeDashboard(result);
      setData(next);
      setSelectedId((current) => next.ecos.some((eco) => eco.id === current) ? current : next.ecos[0]?.id ?? '');
      setLoadFailed(false);
      return true;
    } catch (error) {
      if (requestId !== loadRequestId.current) return false;
      setData(emptyData);
      setLoadFailed(true);
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Could not load the control tower.' });
      return false;
    } finally {
      if (requestId === loadRequestId.current) setLoading(false);
    }
  }, [context.issueKey, context.projectKey]);

  useEffect(() => {
    void view.getContext().then((next) => {
      const safe = (next ?? {}) as PanelContext;
      setContext({
        ...safe,
        issueKey: safe.issueKey ?? safe.extension?.issue?.key,
        projectKey: safe.projectKey ?? safe.extension?.project?.key,
        moduleKey: safe.moduleKey ?? safe.extension?.moduleKey,
      });
      setContextReady(true);
      const mode = safe.theme?.colorMode;
      if (mode === 'dark' || mode === 'light') setTheme(mode);
    }).catch(() => setContextReady(true));
    try {
      void view.theme.enable().catch(() => undefined);
    } catch {
      // Theme integration is not available in every Forge host.
    }
  }, []);

  useEffect(() => {
    if (!contextReady) return;
    if (!isByline) {
      void loadData();
      return;
    }
    void call<unknown>('get-sop-governance', { pageId }).then((result) => {
      const raw = asObject(result);
      setGovernance({
        parts: list(raw.parts).map(asObject).map((item) => ({
          partId: text(item.partId), name: text(item.name), issueKey: text(item.issueKey),
        })),
        ecos: list(raw.ecos).map(asObject).map((item) => ({
          issueKey: text(item.issueKey), title: text(item.title), acknowledged: item.acknowledged === true,
        })),
      });
    }).catch((error: unknown) => {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Could not load SOP governance.' });
    }).finally(() => setLoading(false));
  }, [contextReady, isByline, loadData, pageId]);

  useEffect(() => {
    if (selectedEco) {
      setReason(selectedEco.changeReason);
      setFffImpact(selectedEco.fffImpact);
      setDispositionDraft(selectedEco.dispositions);
    }
  }, [selectedEco]);

  useEffect(() => {
    setSignoffRole('');
    setSignoffDecision('');
    setSignoffComment('');
    setPacketMarkdown('');
  }, [selectedEco?.id]);

  useEffect(() => {
    setEcoReason('');
    setAffectedPartIds([]);
    setEcoFffAnswers(emptyFffAnswers);
    setEcoDispositions({});
    setEcoErrors([]);
  }, [context.issueKey]);

  const runAction = async (label: string, action: () => Promise<unknown>, success: string, refresh = true) => {
    setBusy(label);
    setNotice(null);
    try {
      const result = await action();
      const raw = asObject(result);
      const message = text(pick(raw, 'message', 'summary'), success);
      const graphSync = asObject(raw.graphSync);
      const warning = text(pick(raw, 'warning')) || text(pick(graphSync, 'warning'));
      const refreshed = refresh ? await loadData() : true;
      if (refreshed) setNotice({
        kind: warning || raw.ready === false || raw.status === 'markdown_fallback' ? 'info' : 'success',
        text: warning ? `${message} ${warning}` : message,
      });
      return result;
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : `Unable to ${label.toLowerCase()}.` });
      return null;
    } finally {
      setBusy('');
    }
  };

  const analyze = () => runAction('Analyzing ECO', () => call('analyze-eco-blast-radius', { ecoKey: selectedEco?.id ?? '', issueKey: context.issueKey }), 'Blast-radius analysis complete.', true);
  const saveParameters = () => runAction('Saving parameters', () => call('update-eco-parameters', {
    ecoKey: selectedEco?.id ?? '',
    affectedParts: selectedEco?.parts ?? [],
    changeReason: reason,
    fffImpact: fffImpact ?? selectedEco?.fffImpact,
    dispositions: Object.fromEntries(Object.entries(dispositionDraft).filter(([, value]) => value)),
  }), 'ECO parameters saved.', true);
  const verifyGate = () => runAction('Verifying release gate', () => call('verify-eco-release-gate', { ecoKey: selectedEco?.id ?? '' }), 'Release gate verified.', true);
  const publishPacket = () => runAction('Publishing DHF packet', () => call('generate-dhf-compliance-packet', {
    ecoKey: selectedEco?.id ?? '',
    ...(spaceKey.trim() ? { spaceKey: spaceKey.trim() } : {}),
  }), 'DHF packet published.', true).then((result) => {
    setPacketMarkdown(text(asObject(result).markdown));
  });
  const removeBomNode = (issueKey: string) => runAction('Removing BOM node', () => call('remove-bom-node', {
    projectKey: context.projectKey,
    issueKey,
  }), 'BOM node removed.', true);
  const acknowledgeSop = (sopId: string) => runAction('Acknowledging SOP', () => call('acknowledge-sop', {
    ecoKey: selectedEco?.id ?? '',
    sopId,
    acknowledged: true,
  }), `${sopId} acknowledged.`, true);
  const submitSignoff = () => runAction('Recording sign-off', () => call('record-eco-signoff', {
    ecoKey: selectedEco?.id ?? '',
    role: signoffRole,
    decision: signoffDecision,
    comment: signoffComment,
  }), 'Sign-off recorded.', true).then((result) => {
    if (result) setSignoffComment('');
  });
  const registerBomNode = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsed = parseBomNodeForm(bomValues);
    const errors = [...parsed.errors];
    if (!context.projectKey?.trim()) errors.push('Open the control tower from a Jira project before registering a BOM node.');
    setBomErrors(errors);
    if (errors.length || !parsed.node || !context.projectKey) return;
    return runAction('Registering BOM node', () => call('register-bom-node', {
      projectKey: context.projectKey,
      issueKey: bomValues.issueKey.trim(),
      node: parsed.node,
    }), 'BOM node registered.', true).then((result) => {
      if (result) {
        setBomValues(emptyBomValues);
        setBomErrors([]);
      }
    });
  };
  const registerEco = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const errors: string[] = [];
    if (!context.issueKey?.trim()) errors.push('A real active Jira issue is required.');
    if (!ecoReason) errors.push('Select a change reason.');
    if (!affectedPartIds.length) errors.push('Select at least one affected part from the live BOM catalog.');
    const missingFlags = FFF_FIELDS.filter(({ key }) => !ecoFffAnswers[key]);
    if (missingFlags.length) errors.push(`Select yes or no for every FFF field: ${missingFlags.map(({ label }) => label).join(', ')}.`);
    const missingDispositions = affectedPartIds.filter((partId) => !ecoDispositions[partId]);
    if (missingDispositions.length) errors.push(`Select a disposition for every affected part.`);
    setEcoErrors(errors);
    if (errors.length || !context.issueKey || !ecoReason) return;
    const fffImpact: FffImpact = Object.fromEntries(
      FFF_FIELDS.map(({ key }) => [key, ecoFffAnswers[key] === 'YES']),
    ) as FffImpact;
    const dispositions = Object.fromEntries(
      affectedPartIds.map((partId) => [partId, ecoDispositions[partId]]),
    ) as Record<string, Disposition>;
    return runAction('Registering ECO', () => call('register-eco', {
      issueKey: context.issueKey,
      changeReason: ecoReason,
      affectedPartIds,
      fffImpact,
      dispositions,
    }), 'ECO registered.', true).then((result) => {
      if (result) setEcoErrors([]);
    });
  };
  const toggleAffectedPart = (partId: string, checked: boolean) => {
    setAffectedPartIds((current) => checked
      ? [...current, partId]
      : current.filter((value) => value !== partId));
    if (!checked) {
      setEcoDispositions((current) => {
        const next = { ...current };
        delete next[partId];
        return next;
      });
    }
  };
  const setImpactFlag = (key: FffField, value: boolean) =>
    setFffImpact((current) => {
      const currentEcoImpact = current ?? selectedEco?.fffImpact;
      return currentEcoImpact ? { ...currentEcoImpact, [key]: value } : current;
    });
  const hasData = !loading && selectedEco !== undefined;
  const shellTitle = isIssuePanel ? `ECO · ${context.issueKey ?? selectedEco?.id ?? 'Issue panel'}` : 'ECO Control Tower';

  if (isByline) {
    return (
      <main className={`app-shell theme-${theme}`}>
        <section className="content">
          {notice && <div className={`notice notice-${notice.kind}`} role="status"><span>{notice.text}</span></div>}
          {loading ? <div className="loading-state"><div className="spinner" /><span>Loading SOP governance…</span></div> : governance && (
            <section className="card setup-card">
              <span className="section-kicker">SOP GOVERNANCE</span>
              <h2>{governance.parts.length ? `Controls ${governance.parts.length} BOM part${governance.parts.length === 1 ? '' : 's'}` : 'Not linked to any BOM part you can see'}</h2>
              {governance.parts.map((part) => <p key={part.issueKey}><b>{part.partId}</b> · {part.name} · {part.issueKey}</p>)}
              {governance.parts.length > 0 && <h3>ECOs relying on this page</h3>}
              {governance.parts.length > 0 && !governance.ecos.length && <p>None registered.</p>}
              {governance.ecos.map((eco) => <p key={eco.issueKey}><b>{eco.issueKey}</b> · {eco.title} · {eco.acknowledged ? 'Current version acknowledged' : 'Acknowledgement needed'}</p>)}
            </section>
          )}
        </section>
      </main>
    );
  }

  return (
    <main className={`app-shell theme-${theme}`}>
      <header className="topbar">
        <div className="brand-lockup">
          <div className="brand-mark" aria-hidden="true"><span /></div>
          <div><div className="brand-name">ThreadLock</div><div className="brand-sub">CHANGE CONTROL</div></div>
        </div>
        <div className="topbar-right">
          <span className="environment-tag"><span className="live-dot" /> QMS WORKSPACE</span>
          <button className="icon-button theme-toggle" title="Toggle color theme" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} aria-label="Toggle color theme">
            {theme === 'dark' ? '☼' : '◐'}
          </button>
          <div className="avatar" title={selectedEco?.owner || 'ThreadLock'}>{selectedEco?.owner ? selectedEco.owner.split(' ').map((part) => part[0]).join('').slice(0, 2).toUpperCase() : 'TL'}</div>
        </div>
      </header>

      <div className={`page ${isIssuePanel ? 'page-issue' : ''}`}>
        {!isIssuePanel && (
          <aside className="sidebar">
            <div className="workspace-label">WORKSPACE</div>
            <div className="side-link active"><span className="nav-icon">▦</span> Control tower <span className="side-count">{data.kpis.open}</span></div>
            <div className="sidebar-bottom">
              <div className="sidebar-rule" />
              <div className="secure-note"><span className="shield">◆</span><span><b>Traceable by design</b><small>Sign-offs are hash-chained</small></span></div>
            </div>
          </aside>
        )}

        <section className="content">
          <div className="breadcrumbs"><span>ThreadLock</span><span className="crumb-slash">/</span><b>{shellTitle}</b></div>
          <div className="page-heading">
            <div>
              <div className="eyebrow"><span className="eyebrow-line" /> ENGINEERING CHANGE MANAGEMENT</div>
              <h1>{isIssuePanel ? selectedEco?.id ?? context.issueKey ?? 'Issue panel' : 'Control tower'}<span className="heading-period">.</span></h1>
              <p className="page-description">{isIssuePanel ? 'Review change impact and release readiness for this Jira issue.' : 'A single source of truth for every engineering change, from impact analysis to release.'}</p>
            </div>
            <div className="heading-actions">
              <button className="button button-quiet" onClick={() => void loadData()} disabled={loading}><span className="refresh-glyph">↻</span> Refresh</button>
              <button className="button button-primary" onClick={() => void analyze()} disabled={!hasData || Boolean(busy)}><span>✦</span> Analyze ECO</button>
            </div>
          </div>

          {notice && <div className={`notice notice-${notice.kind}`} role="status"><span className="notice-icon">{notice.kind === 'error' ? '!' : notice.kind === 'success' ? '✓' : 'i'}</span><span>{notice.text}</span><button aria-label="Dismiss notification" onClick={() => setNotice(null)}>×</button></div>}

          {loading && <div className="loading-state"><div className="spinner" /><span>Loading control tower…</span></div>}

          {!loading && (
            <>
              {!isIssuePanel && (
                <div className="kpi-grid">
                  <Kpi label="OPEN ECOs" value={data.kpis.open} icon="◇" tone="blue" trend="In this project" />
                  <Kpi label="BLOCKED RELEASES" value={data.kpis.blocked} icon="!" tone="amber" trend="Require action" />
                  <Kpi label="READY TO RELEASE" value={data.kpis.ready} icon="✓" tone="green" trend="All gates satisfied" />
                  <Kpi label="IMPACTED PARTS" value={data.kpis.parts} icon="⌘" tone="violet" trend="In active ECOs" />
                </div>
              )}

              {loadFailed ? (
                <section className="empty-card error-card">
                  <div className="empty-art error-art"><span>!</span></div>
                  <span className="eyebrow">CONTROL TOWER UNAVAILABLE</span>
                  <h2>We couldn’t load your workspace</h2>
                  <p>Check your connection or Forge permissions, then try again. Your workspace data has not been changed.</p>
                  <button className="button button-primary" onClick={() => void loadData()} disabled={loading}>{loading ? 'Retrying…' : 'Try again'}</button>
                  {!isIssuePanel && context.projectKey && (
                    <div className="registration-form">
                      <p className="form-hint">If a BOM source issue was deleted, a project administrator can remove it from the catalog here.</p>
                      <label className="field"><span>DELETED ISSUE KEY</span><input value={removeKey} onChange={(event) => setRemoveKey(event.target.value)} autoComplete="off" /></label>
                      <button className="button button-outline" disabled={Boolean(busy) || !removeKey.trim()} onClick={() => void removeBomNode(removeKey.trim())}>Remove from catalog</button>
                    </div>
                  )}
                </section>
              ) : (
                <>
                  {isIssuePanel && !selectedEco && (
                    context.issueKey && data.bomNodes.length ? (
                      <EcoRegistrationForm
                        issueKey={context.issueKey}
                        bomNodes={data.bomNodes}
                        reason={ecoReason}
                        setReason={setEcoReason}
                        affectedPartIds={affectedPartIds}
                        toggleAffectedPart={toggleAffectedPart}
                        answers={ecoFffAnswers}
                        setAnswers={setEcoFffAnswers}
                        dispositions={ecoDispositions}
                        setDispositions={setEcoDispositions}
                        errors={ecoErrors}
                        busy={busy}
                        onSubmit={registerEco}
                      />
                    ) : (
                      <section className="card setup-card" role="status">
                        <span className="section-kicker">ISSUE REGISTRATION</span>
                        <h2>{context.issueKey ? 'Link BOM nodes before registering an ECO' : 'Open an active Jira issue'}</h2>
                        <p>{context.issueKey
                          ? 'This project has no live BOM nodes in its Jira app-property catalog. Link real BOM issues from the project control tower first.'
                          : 'ThreadLock needs the active Jira issue context to register live issue data.'}</p>
                      </section>
                    )
                  )}
                  {!isIssuePanel && !data.ecos.length && (
                    <section className="card setup-card" role="status">
                      <span className="section-kicker">LIVE JIRA RECORDS</span>
                      <h2>No ECOs are registered for this project</h2>
                      <p>{data.setupMessage || 'Open an existing Jira issue and use its ThreadLock panel to register it as an ECO.'}</p>
                    </section>
                  )}
                  {selectedEco && (
                  <>
                    {!isIssuePanel && (
                      <section className="eco-overview card">
                        <div className="overview-head">
                          <div>
                            <span className="section-kicker">ACTIVE ENGINEERING CHANGES</span>
                            <h2>Your ECO portfolio</h2>
                          </div>
                          <div className="overview-tools">
                            <label className="search-field"><span>⌕</span><input aria-label="Search ECOs" placeholder="Search ECOs…" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
                          </div>
                        </div>
                        <div className="eco-table">
                          <div className="table-head"><span>CHANGE</span><span>PRODUCT</span><span>STATUS</span><span>EXPOSURE</span><span>OWNER</span><span>READINESS</span></div>
                          {visibleEcos.map((eco) => (
                            <button className={`eco-row ${eco.id === selectedEco?.id ? 'selected' : ''}`} key={eco.id} onClick={() => setSelectedId(eco.id)}>
                              <span className="change-cell"><b>{eco.id}</b><small>{eco.title}</small></span>
                              <span>{eco.product || '—'}</span>
                              <span><StatusPill value={eco.status} /></span>
                              <span>{eco.inventoryExposure ? formatUsd(eco.inventoryExposure) : '—'}{eco.affectedUnits ? <small className="subtle"> · {eco.affectedUnits} units</small> : null}</span>
                              <span className="owner-cell">{eco.owner && <span className="mini-avatar">{eco.owner.split(' ').map((part) => part[0]).join('').slice(0, 2)}</span>}{eco.owner || '—'}</span>
                              <span className="readiness-cell"><span className="mini-progress"><i style={{ width: `${Math.min(100, Math.max(0, eco.readiness ?? 0))}%` }} /></span><b>{eco.readiness === null ? '—' : `${eco.readiness}%`}</b></span>
                            </button>
                          ))}
                          {visibleEcos.length === 0 && <div className="table-empty">No ECOs match “{search}”.</div>}
                        </div>
                      </section>
                    )}

                    <section className="detail-heading">
                      <div><span className="section-kicker">CHANGE DETAIL</span><h2>{selectedEco.id} <StatusPill value={selectedEco.status} /></h2><p>{selectedEco.title}</p></div>
                      <div className="detail-meta"><span><small>OWNER</small><b>{selectedEco.owner || '—'}</b></span><span><small>LAST UPDATED</small><b>{formatDate(selectedEco.updated)}</b></span></div>
                    </section>

                    <div className="work-grid">
                      <div className="primary-column">
                        <BomCard eco={selectedEco} bomNodes={data.bomNodes} selectedNode={selectedNode} onSelect={setSelectedNode} />
                        <section className="card parameters-card">
                          <div className="card-heading"><div><span className="section-kicker">CHANGE RECORD</span><h3>Parameters & dispositions</h3></div><span className="card-icon">⌘</span></div>
                          <div className="form-grid">
                            <label className="field field-wide"><span>CHANGE REASON</span><select value={reason} onChange={(event) => setReason(event.target.value as ChangeReason | '')}><option value="">Select a change reason</option>{CHANGE_REASONS.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
                            <div className="field field-wide"><span>FIT, FORM & FUNCTION IMPACT</span><div className="toggle-grid">
                              <ImpactToggle label="Form" checked={fffImpact?.form ?? selectedEco.fffImpact.form} onChange={(checked) => setImpactFlag('form', checked)} />
                              <ImpactToggle label="Fit" checked={fffImpact?.fit ?? selectedEco.fffImpact.fit} onChange={(checked) => setImpactFlag('fit', checked)} />
                              <ImpactToggle label="Function" checked={fffImpact?.function ?? selectedEco.fffImpact.function} onChange={(checked) => setImpactFlag('function', checked)} />
                              <ImpactToggle label="Safety critical" checked={fffImpact?.safetyCritical ?? selectedEco.fffImpact.safetyCritical} onChange={(checked) => setImpactFlag('safetyCritical', checked)} />
                              <ImpactToggle label="Sterilization impact" checked={fffImpact?.sterilizationImpact ?? selectedEco.fffImpact.sterilizationImpact} onChange={(checked) => setImpactFlag('sterilizationImpact', checked)} />
                            </div></div>
                            {selectedEco.impactedParts.map(({ partId, depth }) => (
                              <label className="field" key={partId}><span>{partId} · {depth === 0 ? 'AFFECTED' : `${depth} LEVEL${depth === 1 ? '' : 'S'} UP`}</span><select aria-label={`Disposition for ${partId}`} value={dispositionDraft[partId] ?? ''} onChange={(event) => setDispositionDraft({ ...dispositionDraft, [partId]: event.target.value })}><option value="">Select disposition</option>{DISPOSITIONS.map((value) => <option key={value} value={value}>{value.replaceAll('_', ' ')}</option>)}</select></label>
                            ))}
                          </div>
                          <div className="form-footer"><span>Changing impact or dispositions makes earlier sign-offs stale.</span><button className="button button-primary button-small" onClick={() => void saveParameters()} disabled={Boolean(busy) || !CHANGE_REASONS.includes(reason as ChangeReason)}>{busy === 'Saving parameters' ? 'Saving…' : 'Save parameters'}</button></div>
                        </section>
                      </div>

                      <aside className="secondary-column">
                        <section className="card readiness-card">
                          <div className="card-heading"><div><span className="section-kicker">RELEASE CONTROL</span><h3>Gate readiness</h3></div><span className="gate-lock">⌑</span></div>
                          <div className="readiness-score">
                            <div className="ring" style={{ '--percent': `${Math.min(100, Math.max(0, selectedEco.readiness ?? 0))}%` } as CSSProperties}><span>{selectedEco.readiness ?? '—'}{selectedEco.readiness === null ? null : <small>%</small>}</span></div>
                            <div><b>{selectedEco.blockers.length ? 'Action required' : 'No blockers listed'}</b><small>{selectedEco.blockers.length ? `${selectedEco.blockers.length} release blockers` : 'Run verification to confirm readiness'}</small></div>
                          </div>
                          <div className="blocker-list">
                            {selectedEco.blockers.length ? selectedEco.blockers.map((blocker, index) => <div className="blocker" key={`${blocker}-${index}`}><span className="blocker-mark">!</span><span>{blocker}</span></div>) : <div className="clear-state">No blockers returned</div>}
                          </div>
                          {selectedEco.regulatoryTriggers.map((trigger) => <p className="registration-copy" key={trigger.id}><b>{trigger.standard}</b>: {trigger.reason}</p>)}
                          <button className="button button-outline full-width" onClick={() => void verifyGate()} disabled={Boolean(busy)}>{busy === 'Verifying release gate' ? 'Verifying…' : 'Verify release gate'} <span>→</span></button>
                          <div className="gate-foot"><span>Deterministic checks</span><span className="secure-icon">◆</span></div>
                        </section>

                        <section className="card approvals-card">
                          <div className="card-heading"><div><span className="section-kicker">REQUIRED APPROVALS</span><h3>Sign-off workflow</h3></div><span className="approval-count">{selectedEco.signoffs.filter((item) => item.status.toLowerCase() === 'approved').length}/{selectedEco.signoffs.length}</span></div>
                          <div className="approval-list">
                            {selectedEco.signoffs.length ? selectedEco.signoffs.map((item, index) => <div className="approval-row" key={`${item.role}-${index}`}><span className={`approval-check ${item.status.toLowerCase() === 'approved' ? 'done' : ''}`}>{item.status.toLowerCase() === 'approved' ? '✓' : '·'}</span><span><b>{item.role || 'Role not provided'}</b><small>{item.name || 'Awaiting sign-off'}</small></span><span className={`approval-status ${item.status.toLowerCase()}`}>{item.status || 'Unknown'}</span></div>) : <div className="subsection-empty">No sign-offs recorded.</div>}
                          </div>
                          <div className="signoff-form">
                            <label className="field"><span>ROLE</span><select value={signoffRole} onChange={(event) => setSignoffRole(event.target.value as SignoffRole | '')}><option value="">Select role</option>{SIGNOFF_ROLES.filter((value) => selectedEco.signoffs.some((item) => item.role === value)).map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
                            <label className="field"><span>DECISION</span><select value={signoffDecision} onChange={(event) => setSignoffDecision(event.target.value as SignoffDecision | '')}><option value="">Select decision</option>{SIGNOFF_DECISIONS.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
                            <label className="field"><span>RATIONALE</span><input value={signoffComment} onChange={(event) => setSignoffComment(event.target.value)} placeholder="Why you made this decision" required maxLength={2000} /></label>
                            <button className="button button-primary full-width" onClick={() => void submitSignoff()} disabled={Boolean(busy) || !signoffRole || !signoffDecision || !signoffComment.trim()}>{busy === 'Recording sign-off' ? 'Recording…' : 'Record sign-off'} <span>→</span></button>
                          </div>
                        </section>

                        <section className="card sop-card">
                          <div className="card-heading"><div><span className="section-kicker">CONTROLLED DOCUMENTS</span><h3>SOP acknowledgment</h3></div><span className="card-icon">▤</span></div>
                          <div className="sop-list">{selectedEco.sops.length ? selectedEco.sops.map((sop) => <div className="sop-row" key={sop.id}><span className={`doc-icon ${sop.acknowledged ? 'acknowledged' : ''}`}>{sop.acknowledged ? '✓' : '▤'}</span><span><b>{sop.id}</b><small>{sop.title} · {sop.revision}</small></span>{sop.acknowledged ? <span className="ack-label">ACKNOWLEDGED</span> : <button className="text-button" onClick={() => void acknowledgeSop(sop.id)} disabled={Boolean(busy)}>Acknowledge</button>}</div>) : <div className="subsection-empty">No SOPs returned for this ECO.</div>}</div>
                          <div className="publish-box"><div><b>Design history file</b><small>Compile a traceable DHF change packet</small></div><button className="button button-outline button-small" onClick={() => void publishPacket()} disabled={Boolean(busy)}>{busy === 'Publishing DHF packet' ? 'Publishing…' : 'Publish packet'}</button></div>
                          {!selectedEco.dhfPacketUrl && <label className="field"><span>CONFLUENCE SPACE KEY <em>NEEDED IF THE SITE HAS SEVERAL</em></span><input value={spaceKey} onChange={(event) => setSpaceKey(event.target.value)} autoComplete="off" /></label>}
                          {selectedEco.dhfPacketUrl && <button className="text-button" onClick={() => void router.open(selectedEco.dhfPacketUrl)}>Open published packet</button>}
                          {packetMarkdown && <label className="field"><span>MARKDOWN PACKET</span><textarea readOnly rows={10} value={packetMarkdown} /></label>}
                        </section>
                      </aside>
                    </div>

                  </>
                  )}
                  {!isIssuePanel && (
                    <>
                      <BomRegistrationForm
                        values={bomValues}
                        setValues={setBomValues}
                        errors={bomErrors}
                        projectKey={context.projectKey}
                        busy={busy}
                        onSubmit={registerBomNode}
                      />
                      {data.bomNodes.length > 0 && <BomCatalogCard nodes={data.bomNodes} busy={Boolean(busy)} onRemove={(issueKey) => void removeBomNode(issueKey)} />}
                    </>
                  )}
                </>
              )}
              <footer className="page-footer"><span><span className="footer-shield">◆</span> ThreadLock keeps change decisions traceable and review-ready.</span><span title={data.graphWarning || undefined}>{data.contextSource === 'teamwork-graph+canonical' ? 'JIRA RECORDS + TEAMWORK GRAPH' : 'JIRA RECORDS · TEAMWORK GRAPH UNAVAILABLE'}</span></footer>
            </>
          )}
        </section>
      </div>
    </main>
  );
}

function Kpi({ label, value, icon, tone, trend }: { label: string; value: string; icon: string; tone: string; trend: string }) {
  return <article className="kpi-card"><div className="kpi-top"><span>{label}</span><i className={`kpi-icon ${tone}`}>{icon}</i></div><div className="kpi-value">{value}</div><div className="kpi-trend"><span className={`trend-dot ${tone}`} />{trend}</div></article>;
}

function StatusPill({ value }: { value: string }) {
  const status = value.toLowerCase();
  const tone = status.includes('block') || status.includes('hold') ? 'danger' : status.includes('ready') || status.includes('approv') || status.includes('complete') ? 'success' : status.includes('review') || status.includes('progress') ? 'warning' : 'neutral';
  return <span className={`status-pill ${tone}`}><i />{value || 'Not provided'}</span>;
}

function ImpactToggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="impact-toggle">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <span className="toggle-switch" aria-hidden="true" />
      <span className="toggle-label">{label}</span>
    </label>
  );
}

function ErrorList({ errors }: { errors: string[] }) {
  if (!errors.length) return null;
  return <ul className="form-errors" role="alert">{errors.map((error) => <li key={error}>{error}</li>)}</ul>;
}

function BomRegistrationForm({
  values,
  setValues,
  errors,
  projectKey,
  busy,
  onSubmit,
}: {
  values: BomNodeFormValues;
  setValues: (values: BomNodeFormValues) => void;
  errors: string[];
  projectKey?: string;
  busy: string;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const ready = Boolean(projectKey?.trim());
  const setField = (field: keyof BomNodeFormValues, value: string) => setValues({ ...values, [field]: value });
  return (
    <section className="card registration-card">
      <div className="card-heading">
        <div><span className="section-kicker">PROJECT BOM CATALOG</span><h3>Attach a BOM node to a Jira issue</h3></div>
        <span className="card-icon" aria-hidden="true">⌘</span>
      </div>
      <p className="registration-copy">
        Enter actual BOM values for an existing Jira issue. Records are stored in this project’s Jira app-property catalog and in the <code>threadlock.bom.node</code> issue property. No Jira custom fields are created.
      </p>
      {!projectKey && <p className="form-hint" role="note">Open this view from a Jira project to register its BOM catalog.</p>}
      <form className="registration-form" onSubmit={onSubmit} noValidate>
        <p className="form-hint">Leave parent parts and SOP pages blank when none apply.</p>
        <div className="form-grid">
          <label className="field field-wide"><span>EXISTING JIRA ISSUE KEY</span><input value={values.issueKey} onChange={(event) => setField('issueKey', event.target.value)} required autoComplete="off" /></label>
          <label className="field"><span>PART ID</span><input value={values.partId} onChange={(event) => setField('partId', event.target.value)} required /></label>
          <label className="field"><span>NAME</span><input value={values.name} onChange={(event) => setField('name', event.target.value)} required /></label>
          <label className="field"><span>REVISION</span><input value={values.revision} onChange={(event) => setField('revision', event.target.value)} required /></label>
          <label className="field"><span>CATEGORY</span><select value={values.category} onChange={(event) => setField('category', event.target.value)} required><option value="">Select category</option>{BOM_CATEGORIES.map((item) => <option key={item}>{item}</option>)}</select></label>
          <label className="field"><span>REGULATORY PROFILE</span><select value={values.regulatoryProfile} onChange={(event) => setField('regulatoryProfile', event.target.value)} required><option value="">Select regulatory profile</option>{REGULATORY_PROFILES.map((item) => <option key={item}>{item}</option>)}</select></label>
          <label className="field"><span>UNIT COST (USD)</span><input type="number" min="0" step="any" value={values.unitCostUsd} onChange={(event) => setField('unitCostUsd', event.target.value)} required /></label>
          <label className="field"><span>REWORK UNIT COST (USD)</span><input type="number" min="0" step="any" value={values.reworkUnitCostUsd} onChange={(event) => setField('reworkUnitCostUsd', event.target.value)} required /></label>
          <label className="field"><span>STOCK ON HAND</span><input type="number" min="0" step="any" value={values.stockOnHand} onChange={(event) => setField('stockOnHand', event.target.value)} required /></label>
          <label className="field"><span>NON-CANCELABLE PO QTY</span><input type="number" min="0" step="any" value={values.nonCancelablePoQty} onChange={(event) => setField('nonCancelablePoQty', event.target.value)} required /></label>
          <label className="field field-wide"><span>PARENT PART IDS <em>OPTIONAL</em></span><textarea value={values.parentPartIds} onChange={(event) => setField('parentPartIds', event.target.value)} rows={2} aria-describedby="parent-part-hint" /><small id="parent-part-hint" className="form-hint">Assemblies that directly contain this part, separated by commas.</small></label>
          <label className="field field-wide"><span>LINKED SOP PAGES <em>OPTIONAL</em></span><textarea value={values.linkedSopPages} onChange={(event) => setField('linkedSopPages', event.target.value)} rows={3} aria-describedby="sop-pages-hint" /><small id="sop-pages-hint" className="form-hint">One per line: Confluence page ID, then the title. Example format: 123456, Title. The page ID is the number in the page URL.</small></label>
          <label className="field"><span>OWNER TEAM</span><input value={values.ownerTeam} onChange={(event) => setField('ownerTeam', event.target.value)} required /></label>
          <label className="field"><span>SUPPLIER NAME <em>OPTIONAL</em></span><input value={values.supplierName} onChange={(event) => setField('supplierName', event.target.value)} /></label>
        </div>
        <ErrorList errors={errors} />
        <div className="form-footer"><span>All required values must come from your actual BOM record.</span><button className="button button-primary" type="submit" disabled={!ready || Boolean(busy)}>{busy === 'Registering BOM node' ? 'Registering…' : 'Register BOM node'}</button></div>
      </form>
    </section>
  );
}

function EcoRegistrationForm({
  issueKey,
  bomNodes,
  reason,
  setReason,
  affectedPartIds,
  toggleAffectedPart,
  answers,
  setAnswers,
  dispositions,
  setDispositions,
  errors,
  busy,
  onSubmit,
}: {
  issueKey: string;
  bomNodes: BomNode[];
  reason: ChangeReason | '';
  setReason: (value: ChangeReason | '') => void;
  affectedPartIds: string[];
  toggleAffectedPart: (partId: string, checked: boolean) => void;
  answers: Record<FffField, FffAnswer>;
  setAnswers: (value: Record<FffField, FffAnswer>) => void;
  dispositions: Record<string, Disposition | ''>;
  setDispositions: (value: Record<string, Disposition | ''>) => void;
  errors: string[];
  busy: string;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const uniqueNodes = [...new Map(bomNodes.map((node) => [node.partId, node])).values()];
  const ready = Boolean(reason) && affectedPartIds.length > 0 &&
    FFF_FIELDS.every(({ key }) => answers[key] !== '') &&
    affectedPartIds.every((partId) => Boolean(dispositions[partId]));
  return (
    <section className="card registration-card">
      <div className="card-heading">
        <div><span className="section-kicker">ISSUE ECO REGISTRATION</span><h3>Register {issueKey} as an ECO</h3></div>
        <span className="card-icon" aria-hidden="true">◇</span>
      </div>
      <p className="registration-copy">Use the live project BOM catalog and provide an explicit compliance answer and disposition for every selected part.</p>
      <form className="registration-form" onSubmit={onSubmit} noValidate>
        <p className="form-hint">Registration unlocks after you select at least one part, answer yes or no for all five FFF fields, and choose a disposition for every affected part.</p>
        <div className="form-grid">
          <label className="field field-wide"><span>CHANGE REASON</span><select value={reason} onChange={(event) => setReason(event.target.value as ChangeReason | '')} aria-required="true"><option value="">Select a change reason</option>{CHANGE_REASONS.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
          <fieldset className="field field-wide selection-field">
            <legend>AFFECTED PARTS</legend>
            <div className="bom-part-options">
              {uniqueNodes.map((node) => (
                <label key={node.partId} className="part-option">
                  <input type="checkbox" checked={affectedPartIds.includes(node.partId)} onChange={(event) => toggleAffectedPart(node.partId, event.target.checked)} />
                  <span><b>{node.partId}</b><small>{node.name} · {node.revision}</small></span>
                </label>
              ))}
            </div>
          </fieldset>
          {affectedPartIds.length > 0 && (
            <div className="field field-wide">
              <span>DISPOSITION FOR EACH AFFECTED PART</span>
              <div className="form-grid">
                {affectedPartIds.map((partId) => (
                  <label className="field" key={partId}>
                    <span>{partId}</span>
                    <select value={dispositions[partId] ?? ''} onChange={(event) => setDispositions({ ...dispositions, [partId]: event.target.value as Disposition | '' })} aria-label={`Disposition for ${partId}`} required>
                      <option value="">Select disposition</option>
                      {DISPOSITIONS.map((value) => <option key={value} value={value}>{value.replaceAll('_', ' ')}</option>)}
                    </select>
                  </label>
                ))}
              </div>
            </div>
          )}
          <fieldset className="field field-wide selection-field">
            <legend>FIT, FORM & FUNCTION / SAFETY IMPACT</legend>
            <div className="fff-answer-grid">
              {FFF_FIELDS.map(({ key, label }) => (
                <label className="field" key={key}>
                  <span>{label}</span>
                  <select value={answers[key]} onChange={(event) => setAnswers({ ...answers, [key]: event.target.value as FffAnswer })} required>
                    <option value="">Select yes or no</option><option value="YES">Yes</option><option value="NO">No</option>
                  </select>
                </label>
              ))}
            </div>
          </fieldset>
        </div>
        <ErrorList errors={errors} />
        <div className="form-footer"><span>No sign-offs or SOP acknowledgements are created by registration.</span><button className="button button-primary" type="submit" disabled={!ready || Boolean(busy)}>{busy === 'Registering ECO' ? 'Registering…' : 'Register ECO'}</button></div>
      </form>
    </section>
  );
}

function BomCard({ eco, bomNodes, selectedNode, onSelect }: { eco: Eco; bomNodes: BomNode[]; selectedNode: string; onSelect: (id: string) => void }) {
  const depths = new Map(eco.impactedParts.map(({ partId, depth }) => [partId, depth]));
  const affectedNodes = bomNodes
    .filter((node) => depths.has(node.partId))
    .sort((a, b) => (depths.get(a.partId) ?? 0) - (depths.get(b.partId) ?? 0));
  const current = affectedNodes.find((node) => node.partId === selectedNode);
  return (
    <section className="card bom-card">
      <div className="card-heading bom-heading"><div><span className="section-kicker">LIVE BOM RECORDS</span><h3>Blast radius</h3><p>Affected parts first, then every assembly above them.</p></div><span className="impact-badge"><i /> {eco.parts.length} affected · {eco.impactedParts.length} impacted</span></div>
      {affectedNodes.length ? (
        <div className="bom-catalog-list">
          {affectedNodes.map((node) => (
            <button type="button" className={`bom-catalog-row ${selectedNode === node.partId ? 'selected' : ''}`} key={node.partId} onClick={() => onSelect(node.partId)} aria-pressed={selectedNode === node.partId}>
              <span className="node-glyph" aria-hidden="true">◇</span>
              <span className="node-copy"><b>{node.partId} · {node.name}</b><small>{depths.get(node.partId) === 0 ? 'Affected' : `${depths.get(node.partId)} up`} · {node.revision} · {node.category} · Jira {node.sourceIssueKey}</small></span>
              <span className="bom-owner">{node.ownerTeam}</span>
            </button>
          ))}
        </div>
      ) : <div className="bom-empty">No affected parts in this ECO match live BOM catalog records.</div>}
      {current && <div className="bom-legend"><span>Parent parts: {current.parentPartIds.length ? current.parentPartIds.join(', ') : 'None recorded'}</span><span className="node-info">{current.linkedSopPages.length} linked SOP pages</span></div>}
    </section>
  );
}

function BomCatalogCard({ nodes, busy, onRemove }: { nodes: BomNode[]; busy: boolean; onRemove: (issueKey: string) => void }) {
  const [confirming, setConfirming] = useState('');
  return (
    <section className="card bom-catalog-card">
      <div className="card-heading"><div><span className="section-kicker">LIVE PROJECT CATALOG</span><h3>Registered BOM nodes</h3></div><span className="impact-badge">{nodes.length} nodes</span></div>
      <div className="bom-catalog-list">
        {nodes.map((node) => (
          <div className="bom-catalog-row" key={node.partId}>
            <span className="node-glyph" aria-hidden="true">◇</span>
            <span className="node-copy"><b>{node.partId} · {node.name}</b><small>{node.revision} · {node.category} · Jira {node.sourceIssueKey}</small></span>
            <span className="bom-owner">{node.ownerTeam}</span>
            <button className="text-button" disabled={busy} onBlur={() => setConfirming('')} onClick={() => {
              if (confirming !== node.sourceIssueKey) { setConfirming(node.sourceIssueKey); return; }
              setConfirming('');
              onRemove(node.sourceIssueKey);
            }}>{confirming === node.sourceIssueKey ? 'Confirm remove' : 'Remove'}</button>
          </div>
        ))}
      </div>
    </section>
  );
}

export default App;
