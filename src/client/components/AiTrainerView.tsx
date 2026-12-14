import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Edit3,
  Loader2,
  MapPin,
  Mic,
  MicOff,
  Package,
  Plus,
  Search,
  Send,
  Trash2,
} from 'lucide-react';
import type {
  AiEngineMode,
  AiTrainerProfile,
  AiTrainingItem,
  IspPackageItem,
  TrainerCategory,
  TrainerSpeakingStyle,
} from '../../shared/types.ts';
import { BENGALI_ISP_TRAINING_PRESETS } from '../../shared/bengaliPresets.ts';

interface TrainedReplyTestResult {
  replyText: string;
  matchedRuleQuestion?: string;
  matchSource: string;
  createTicket: boolean;
  ticketCategory: string;
  transferRequested?: boolean;
  transferDepartment?: string;
  trxIdSubmitted?: string;
  mikrotikAction?: string;
}

interface AiTrainerViewProps {
  profile: AiTrainerProfile;
  items: AiTrainingItem[];
  ispPackages: IspPackageItem[];
  coverageAreas: string[];
  isTesting: boolean;
  accountExpired: boolean;
  aiEngineMode?: AiEngineMode;
  geminiApiKeyConfigured?: boolean;
  authFetch?: (url: string, init?: RequestInit) => Promise<Response>;
  onSaveProfile: (profile: AiTrainerProfile) => Promise<void>;
  onUpsertItem: (item: AiTrainingItem) => Promise<void>;
  onDeleteItem: (itemId: string) => Promise<void>;
  onBulkAddItems: (items: AiTrainingItem[]) => Promise<void>;
  onSaveCatalog: (
    packages: IspPackageItem[],
    areas: string[]
  ) => Promise<void>;
  onToggleTestVoice: () => void;
}

const CATEGORIES: Array<{ id: TrainerCategory; label: string }> = [
  { id: 'general', label: 'General' },
  { id: 'billing', label: 'Billing' },
  { id: 'support', label: 'Support' },
  { id: 'sales', label: 'Sales' },
  { id: 'policy', label: 'Policy' },
];

const CATEGORY_LABELS: Record<TrainerCategory, string> = {
  general: 'General',
  billing: 'Billing',
  support: 'Support',
  sales: 'Sales',
  policy: 'Policy',
};

const SPEAKING_STYLES: Array<{
  id: TrainerSpeakingStyle;
  label: string;
  hint: string;
}> = [
  {
    id: 'polite_short',
    label: 'Short & Polite',
    hint: '1-3 crisp sentences, friendly phone tone',
  },
  {
    id: 'warm_detailed',
    label: 'Warm & Helpful',
    hint: 'Explains clearly with warm hospitality',
  },
  {
    id: 'direct_formal',
    label: 'Direct & Formal',
    hint: 'Professional, strictly to-the-point',
  },
];

const QUICK_PRESETS = BENGALI_ISP_TRAINING_PRESETS.slice(0, 6);

function createTrainingId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `qa_${Date.now().toString(36)}_${rand}`;
}

export function AiTrainerView({
  profile,
  items,
  ispPackages,
  coverageAreas,
  isTesting,
  accountExpired,
  aiEngineMode = 'auto',
  geminiApiKeyConfigured = false,
  authFetch,
  onSaveProfile,
  onUpsertItem,
  onDeleteItem,
  onBulkAddItems,
  onSaveCatalog,
  onToggleTestVoice,
}: AiTrainerViewProps) {
  // Q&A composer state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [category, setCategory] = useState<TrainerCategory>('general');
  const [savingItem, setSavingItem] = useState(false);
  const [busyItemId, setBusyItemId] = useState<string | null>(null);
  const [itemError, setItemError] = useState<string | null>(null);
  const [itemSuccess, setItemSuccess] = useState<string | null>(null);

  // Zero-API Trained Reply Simulator state
  const [simQuery, setSimQuery] = useState('');
  const [simHint, setSimHint] = useState('');
  const [simBusy, setSimBusy] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);
  const [simResult, setSimResult] = useState<TrainedReplyTestResult | null>(
    null
  );

  // List filter & search state
  const [searchQuery, setSearchQuery] = useState('');
  const [filterCategory, setFilterCategory] = useState<'all' | TrainerCategory>(
    'all'
  );

  // Business profile & general rules state
  const [draftProfile, setDraftProfile] = useState<AiTrainerProfile>(profile);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileSaved, setProfileSaved] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);

  // ISP Packages & Coverage Areas state
  const [pkgName, setPkgName] = useState('');
  const [pkgSpeed, setPkgSpeed] = useState('');
  const [pkgPrice, setPkgPrice] = useState('');
  const [pkgSetupFee, setPkgSetupFee] = useState('');
  const [pkgFeatures, setPkgFeatures] = useState('');
  const [areasText, setAreasText] = useState(() => coverageAreas.join(', '));
  const [savingCatalog, setSavingCatalog] = useState(false);
  const [catalogSaved, setCatalogSaved] = useState<string | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  useEffect(() => {
    setDraftProfile(profile);
  }, [profile]);

  useEffect(() => {
    setAreasText(coverageAreas.join(', '));
  }, [coverageAreas]);

  const activeCount = useMemo(
    () => items.filter((item) => item.enabled).length,
    [items]
  );

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (filterCategory !== 'all' && item.category !== filterCategory) {
        return false;
      }
      if (!q) return true;
      return (
        item.question.toLowerCase().includes(q) ||
        item.answer.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q)
      );
    });
  }, [items, filterCategory, searchQuery]);

  const resetComposer = () => {
    setEditingId(null);
    setQuestion('');
    setAnswer('');
    setCategory('general');
    setItemError(null);
  };

  const handleSubmitItem = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanQ = question.trim();
    const cleanA = answer.trim();
    if (!cleanQ || !cleanA) {
      setItemError(
        'Please enter both the caller question/situation and what the AI should say or do.'
      );
      return;
    }

    setSavingItem(true);
    setItemError(null);
    setItemSuccess(null);

    try {
      const existing = editingId
        ? items.find((i) => i.id === editingId)
        : undefined;
      const nextItem: AiTrainingItem = {
        id: existing ? existing.id : createTrainingId(),
        question: cleanQ.slice(0, 300),
        answer: cleanA.slice(0, 1000),
        category,
        enabled: existing ? existing.enabled : true,
        updatedAt: new Date().toISOString(),
      };
      await onUpsertItem(nextItem);
      setItemSuccess(
        existing
          ? 'Training rule updated — active on your next call.'
          : 'Training rule added — your AI now understands and follows it.'
      );
      resetComposer();
      setTimeout(() => setItemSuccess(null), 4500);
    } catch (err) {
      setItemError(
        err instanceof Error ? err.message : 'Failed to save training rule.'
      );
    } finally {
      setSavingItem(false);
    }
  };

  const handleStartEdit = (item: AiTrainingItem) => {
    setEditingId(item.id);
    setQuestion(item.question);
    setAnswer(item.answer);
    setCategory(item.category);
    setItemError(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleToggleEnabled = async (item: AiTrainingItem) => {
    setBusyItemId(item.id);
    setItemError(null);
    try {
      await onUpsertItem({
        ...item,
        enabled: !item.enabled,
        updatedAt: new Date().toISOString(),
      });
    } catch (err) {
      setItemError(
        err instanceof Error ? err.message : 'Failed to update rule status.'
      );
    } finally {
      setBusyItemId(null);
    }
  };

  const handleDelete = async (itemId: string) => {
    setBusyItemId(itemId);
    setItemError(null);
    try {
      await onDeleteItem(itemId);
      if (editingId === itemId) resetComposer();
    } catch (err) {
      setItemError(
        err instanceof Error ? err.message : 'Failed to delete rule.'
      );
    } finally {
      setBusyItemId(null);
    }
  };

  const handleLoadStarterPack = async () => {
    setSavingItem(true);
    setItemError(null);
    try {
      const nowIso = new Date().toISOString();
      const existingIds = new Set(items.map((i) => i.id));
      const existingQuestions = new Set(
        items.map((i) => i.question.trim().toLowerCase())
      );
      const missingPresets = BENGALI_ISP_TRAINING_PRESETS.filter(
        (preset) =>
          !existingIds.has(`qa_${preset.idSuffix}`) &&
          !existingQuestions.has(preset.question.trim().toLowerCase())
      );

      if (missingPresets.length === 0) {
        setItemSuccess('সবগুলো বাংলা ISP ট্রেনিং নিয়ম আগেই যোগ করা আছে।');
        setTimeout(() => setItemSuccess(null), 4000);
        return;
      }

      const starters: AiTrainingItem[] = missingPresets.map((preset) => ({
        id: `qa_${preset.idSuffix}`,
        question: preset.question,
        answer: preset.answer,
        category: preset.category,
        enabled: true,
        updatedAt: nowIso,
      }));
      await onBulkAddItems(starters);
      setItemSuccess(
        `বাংলা ISP ট্রেনিং প্যাক থেকে ${starters.length}টি নতুন নিয়ম যোগ হয়েছে — যেকোনো নিয়ম Edit করে কাস্টমাইজ করতে পারবেন।`
      );
      setTimeout(() => setItemSuccess(null), 5000);
    } catch (err) {
      setItemError(
        err instanceof Error ? err.message : 'Failed to add starter rules.'
      );
    } finally {
      setSavingItem(false);
    }
  };

  const handleSaveBusinessProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    setProfileError(null);
    setProfileSaved(false);
    try {
      await onSaveProfile({
        businessName: draftProfile.businessName.trim().slice(0, 120),
        agentPersona: draftProfile.agentPersona.trim().slice(0, 200),
        speakingStyle: draftProfile.speakingStyle,
        fallbackInstruction: draftProfile.fallbackInstruction
          .trim()
          .slice(0, 500),
        generalRules: draftProfile.generalRules.trim().slice(0, 2000),
      });
      setProfileSaved(true);
      setTimeout(() => setProfileSaved(false), 3500);
    } catch (err) {
      setProfileError(
        err instanceof Error ? err.message : 'Failed saving business profile.'
      );
    } finally {
      setSavingProfile(false);
    }
  };

  const parseCoverageAreas = (raw: string): string[] => {
    const seen = new Set<string>();
    const parsed: string[] = [];
    for (const part of raw.split(/[\n,;]+/)) {
      const clean = part.trim().slice(0, 80);
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      parsed.push(clean);
      if (parsed.length >= 120) break;
    }
    return parsed;
  };

  const handleAddPackage = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = pkgName.trim();
    const cleanSpeed = pkgSpeed.trim();
    const cleanPrice = pkgPrice.trim();
    if (!cleanName || !cleanSpeed || !cleanPrice) {
      setCatalogError('Enter Package Name, Speed, and Monthly Price.');
      return;
    }
    setSavingCatalog(true);
    setCatalogError(null);
    setCatalogSaved(null);
    try {
      const newPkg: IspPackageItem = {
        id: `pkg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        name: cleanName.slice(0, 80),
        speedMbps: cleanSpeed.slice(0, 40),
        monthlyPrice: cleanPrice.slice(0, 40),
        setupFee: pkgSetupFee.trim().slice(0, 40) || undefined,
        features: pkgFeatures.trim().slice(0, 200) || undefined,
        active: true,
      };
      await onSaveCatalog([newPkg, ...ispPackages].slice(0, 40), coverageAreas);
      setPkgName('');
      setPkgSpeed('');
      setPkgPrice('');
      setPkgSetupFee('');
      setPkgFeatures('');
      setCatalogSaved('Internet package added and synced with AI.');
      setTimeout(() => setCatalogSaved(null), 4000);
    } catch (err) {
      setCatalogError(
        err instanceof Error ? err.message : 'Failed saving package.'
      );
    } finally {
      setSavingCatalog(false);
    }
  };

  const handleLoadStarterPackages = async () => {
    setSavingCatalog(true);
    setCatalogError(null);
    setCatalogSaved(null);
    try {
      const nowKey = Date.now().toString(36);
      const starters: IspPackageItem[] = [
        {
          id: `pkg_${nowKey}_1`,
          name: 'Home Basic',
          speedMbps: '10 Mbps',
          monthlyPrice: '500 BDT',
          setupFee: '500 BDT',
          features: 'Buffer-free YouTube & Facebook, 24/7 support',
          active: true,
        },
        {
          id: `pkg_${nowKey}_2`,
          name: 'Home Plus',
          speedMbps: '15 Mbps',
          monthlyPrice: '700 BDT',
          setupFee: '500 BDT',
          features: 'BDIX high speed + smooth HD streaming',
          active: true,
        },
        {
          id: `pkg_${nowKey}_3`,
          name: 'Family Ultra',
          speedMbps: '25 Mbps',
          monthlyPrice: '1000 BDT',
          setupFee: 'Free OTC',
          features: 'Low gaming ping + Real IP option',
          active: true,
        },
      ];
      await onSaveCatalog([...starters, ...ispPackages].slice(0, 40), coverageAreas);
      setCatalogSaved('Loaded 3 editable starter ISP packages.');
      setTimeout(() => setCatalogSaved(null), 4000);
    } catch (err) {
      setCatalogError(
        err instanceof Error ? err.message : 'Failed loading starter packages.'
      );
    } finally {
      setSavingCatalog(false);
    }
  };

  const handleTogglePackageActive = async (pkgId: string) => {
    setSavingCatalog(true);
    setCatalogError(null);
    try {
      const next = ispPackages.map((p) =>
        p.id === pkgId ? { ...p, active: !p.active } : p
      );
      await onSaveCatalog(next, coverageAreas);
    } catch (err) {
      setCatalogError(
        err instanceof Error ? err.message : 'Failed updating package.'
      );
    } finally {
      setSavingCatalog(false);
    }
  };

  const handleDeletePackage = async (pkgId: string) => {
    setSavingCatalog(true);
    setCatalogError(null);
    try {
      const next = ispPackages.filter((p) => p.id !== pkgId);
      await onSaveCatalog(next, coverageAreas);
    } catch (err) {
      setCatalogError(
        err instanceof Error ? err.message : 'Failed deleting package.'
      );
    } finally {
      setSavingCatalog(false);
    }
  };

  const handleSaveCoverageAreas = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingCatalog(true);
    setCatalogError(null);
    setCatalogSaved(null);
    try {
      const parsed = parseCoverageAreas(areasText);
      await onSaveCatalog(ispPackages, parsed);
      setAreasText(parsed.join(', '));
      setCatalogSaved(`Saved ${parsed.length} coverage area(s) for AI lookup.`);
      setTimeout(() => setCatalogSaved(null), 4000);
    } catch (err) {
      setCatalogError(
        err instanceof Error ? err.message : 'Failed saving coverage areas.'
      );
    } finally {
      setSavingCatalog(false);
    }
  };

  const handleTestTrainedReply = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = simQuery.trim();
    if (!clean || !authFetch) return;
    setSimBusy(true);
    setSimError(null);
    try {
      const res = await authFetch('/api/trainer/test-reply', {
        method: 'POST',
        body: JSON.stringify({
          queryText: clean,
          ...(simHint.trim() ? { customerHint: simHint.trim() } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          (data as { error?: string }).error || 'Failed testing trained reply.'
        );
      }
      setSimResult(data as TrainedReplyTestResult);
    } catch (err) {
      setSimError(
        err instanceof Error ? err.message : 'Failed testing trained reply.'
      );
    } finally {
      setSimBusy(false);
    }
  };

  const isDirectServerActive =
    aiEngineMode === 'direct_server' ||
    (aiEngineMode === 'auto' && !geminiApiKeyConfigured);

  return (
    <div className="space-y-8 max-w-5xl">
      {/* Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-5">
        <div className="space-y-1">
          <h2 className="text-xl font-semibold text-slate-900">AI Trainer</h2>
          <p className="text-sm text-slate-500 max-w-2xl">
            No prompt engineering needed — just write what callers ask and what
            the AI should answer or do. The server understands Bengali, English,
            and Banglish variations automatically on calls and WhatsApp.
          </p>
        </div>

        <button
          type="button"
          onClick={onToggleTestVoice}
          disabled={accountExpired}
          className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 ${
            isTesting
              ? 'bg-red-600 text-white hover:bg-red-700'
              : 'bg-slate-900 text-white hover:bg-slate-800'
          }`}
        >
          {isTesting ? (
            <>
              <MicOff className="h-3.5 w-3.5" />
              End Voice Test
            </>
          ) : (
            <>
              <Mic className="h-3.5 w-3.5" />
              Test Trained AI
            </>
          )}
        </button>
      </div>

      {isDirectServerActive && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-5 py-3.5 text-xs text-emerald-950">
          <span className="font-semibold">
            Direct Server Engine Active (Zero Gemini API Required):
          </span>{' '}
          All incoming/outbound SIP calls, keypad menus (DTMF), and WhatsApp
          messages are handled directly by your server using your trained Q&amp;A
          rules, packages, coverage areas, and SmartISP/MikroTik checks below.
        </div>
      )}

      {/* Section 1: Quick Q&A & Instruction Composer */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              {editingId
                ? 'Edit Training Rule'
                : '01. Teach a Question & Answer'}
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Write in Bangla, Banglish, or English — the AI matches caller
              meaning even if they phrase the question differently.
            </p>
          </div>
          <div className="text-xs text-slate-500 tabular-nums">
            <span className="font-semibold text-slate-900">{activeCount}</span>{' '}
            active <span aria-hidden="true">·</span>{' '}
            <span>{items.length} / 100 saved</span>
          </div>
        </div>

        {/* 1-Click Preset Fillers */}
        {!editingId && (
          <div className="space-y-2">
            <div className="text-xs font-medium text-slate-600">
              Quick templates (click to pre-fill &amp; customize)
            </div>
            <div className="flex flex-wrap gap-2">
              {QUICK_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    setQuestion(preset.question);
                    setAnswer(preset.answer);
                    setCategory(preset.category);
                    setItemError(null);
                  }}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  + {preset.label}
                </button>
              ))}
            </div>
          </div>
        )}

        <form onSubmit={handleSubmitItem} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="trainer-question"
              className="block text-xs font-medium text-slate-700"
            >
              Caller Question or Situation (কাস্টমার কী জিজ্ঞেস করলে)
            </label>
            <input
              id="trainer-question"
              type="text"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              maxLength={300}
              placeholder="e.g. বিল কিভাবে দিব? বিকাশ নাম্বার কত? / How do I pay my bill?"
              className="w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="trainer-answer"
              className="block text-xs font-medium text-slate-700"
            >
              What AI Should Answer or Do (AI কী উত্তর দেবে বা কী নির্দেশনা মানবে)
            </label>
            <textarea
              id="trainer-answer"
              rows={3}
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              maxLength={1000}
              placeholder="e.g. বলবে আমাদের বিকাশ মার্চেন্ট 017XXXXXXXX নম্বরে রেফারেন্সে ইউজারনেম দিয়ে পেমেন্ট করতে হবে।"
              className="w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none leading-relaxed"
            />
            <div className="flex justify-end text-[11px] text-slate-400 tabular-nums">
              {answer.length} / 1000
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
            <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
              {CATEGORIES.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setCategory(cat.id)}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    category === cat.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2.5">
              {editingId && (
                <button
                  type="button"
                  onClick={resetComposer}
                  className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Cancel
                </button>
              )}
              <button
                type="submit"
                disabled={savingItem}
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {savingItem ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Plus className="h-3.5 w-3.5" />
                )}
                {editingId ? 'Update Rule' : 'Add Training Rule'}
              </button>
            </div>
          </div>

          {itemError && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
              {itemError}
            </div>
          )}

          {itemSuccess && (
            <div className="inline-flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs text-emerald-800">
              <Check className="h-3.5 w-3.5 shrink-0" />
              <span>{itemSuccess}</span>
            </div>
          )}
        </form>
      </section>

      {/* Zero-API Trained Reply Simulator */}
      {authFetch && (
        <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Test Trained Reply (Zero-API Server Simulator)
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Type any Bangla, Banglish, or English customer message to test
                how the direct server responds using your rules without Gemini API.
              </p>
            </div>
          </div>

          <form
            onSubmit={handleTestTrainedReply}
            className="grid grid-cols-1 gap-2.5 sm:grid-cols-12"
          >
            <input
              type="text"
              value={simQuery}
              onChange={(e) => setSimQuery(e.target.value)}
              placeholder="e.g. Amar net slow / বিকাশ নাম্বার কত? / মিরপুর ১০ এ নতুন লাইন নেবো"
              className="sm:col-span-7 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
            <input
              type="text"
              value={simHint}
              onChange={(e) => setSimHint(e.target.value)}
              placeholder="Optional phone or PPPoE user"
              className="sm:col-span-3 rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
            <button
              type="submit"
              disabled={simBusy || !simQuery.trim()}
              className="sm:col-span-2 inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              {simBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              Test Reply
            </button>
          </form>

          {simError && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs text-red-700">
              {simError}
            </div>
          )}

          {simResult && (
            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-medium text-slate-600">
                <span className="rounded bg-white border border-slate-200 px-2 py-0.5 font-mono text-slate-800">
                  Source: {simResult.matchSource}
                </span>
                {simResult.matchedRuleQuestion && (
                  <span className="text-emerald-700">
                    Matched Rule: &ldquo;{simResult.matchedRuleQuestion.slice(0, 70)}&rdquo;
                  </span>
                )}
                {simResult.createTicket && (
                  <span className="text-amber-700">
                    Ticket: {simResult.ticketCategory}
                  </span>
                )}
                {simResult.trxIdSubmitted && (
                  <span className="font-mono text-emerald-700">
                    TrxID: {simResult.trxIdSubmitted}
                  </span>
                )}
                {simResult.transferRequested && (
                  <span className="text-indigo-700">
                    Transfer: {simResult.transferDepartment || 'default'}
                  </span>
                )}
                {simResult.mikrotikAction &&
                  simResult.mikrotikAction !== 'none' && (
                    <span className="text-purple-700">
                      MikroTik: {simResult.mikrotikAction}
                    </span>
                  )}
              </div>
              <p className="text-sm text-slate-900 whitespace-pre-line leading-relaxed">
                {simResult.replyText}
              </p>
            </div>
          )}
        </section>
      )}

      {/* Section 2: Trained Q&A Knowledge List */}
      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-6 py-4">
          <h3 className="text-base font-semibold text-slate-900">
            02. Trained Q&amp;A Knowledge Base
          </h3>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={savingItem}
              onClick={() => void handleLoadStarterPack()}
              className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              + বাংলা ISP প্যাক লোড ({BENGALI_ISP_TRAINING_PRESETS.length} নিয়ম)
            </button>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search questions..."
                className="w-48 sm:w-56 rounded-lg border border-slate-200 bg-white pl-8 pr-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 overflow-x-auto">
              {(['all', ...CATEGORIES.map((c) => c.id)] as const).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setFilterCategory(cat)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    filterCategory === cat
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {cat === 'all' ? 'All' : CATEGORY_LABELS[cat]}
                </button>
              ))}
            </div>
          </div>
        </div>

        {items.length === 0 ? (
          <div className="px-6 py-12 text-center space-y-3">
            <p className="text-sm font-medium text-slate-900">
              No Q&amp;A training rules added yet
            </p>
            <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
              Add your first question &amp; answer above, or load the full
              Bangladeshi Bengali ISP pack ({BENGALI_ISP_TRAINING_PRESETS.length} rules) right away.
            </p>
            <button
              type="button"
              disabled={savingItem}
              onClick={() => void handleLoadStarterPack()}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
            >
              Load Full Bangla ISP Pack ({BENGALI_ISP_TRAINING_PRESETS.length} Rules)
            </button>
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="px-6 py-10 text-center text-sm text-slate-500">
            No training rules match your current search or category filter.
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {filteredItems.map((item) => {
              const isBusy = busyItemId === item.id;
              return (
                <div
                  key={item.id}
                  className={`px-6 py-4 transition-colors hover:bg-slate-50/70 ${
                    item.enabled ? '' : 'opacity-60'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex items-center gap-2 text-xs text-slate-500">
                        <span>{CATEGORY_LABELS[item.category]}</span>
                        <span aria-hidden="true">·</span>
                        <span
                          className={
                            item.enabled
                              ? 'font-medium text-emerald-700'
                              : 'font-medium text-slate-500'
                          }
                        >
                          {item.enabled ? 'Active' : 'Paused'}
                        </span>
                      </div>
                      <p className="text-sm font-semibold text-slate-900 break-words">
                        {item.question}
                      </p>
                      <p className="text-sm text-slate-600 leading-relaxed whitespace-pre-line break-words">
                        {item.answer}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleToggleEnabled(item)}
                        className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {item.enabled ? 'Pause' : 'Enable'}
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleStartEdit(item)}
                        aria-label="Edit rule"
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleDelete(item.id)}
                        aria-label="Delete rule"
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 hover:border-red-200 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Section 3: Business Identity & General Rules */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
        <div>
          <h3 className="text-base font-semibold text-slate-900">
            03. Business Identity &amp; General Rules
          </h3>
          <p className="mt-0.5 text-xs text-slate-500">
            Tell the AI who it represents, how to speak, and what to do if a
            caller asks something not listed above.
          </p>
        </div>

        <form onSubmit={handleSaveBusinessProfile} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label
                htmlFor="trainer-business"
                className="block text-xs font-medium text-slate-700"
              >
                Company / Business Name
              </label>
              <input
                id="trainer-business"
                type="text"
                value={draftProfile.businessName}
                onChange={(e) =>
                  setDraftProfile((prev) => ({
                    ...prev,
                    businessName: e.target.value,
                  }))
                }
                maxLength={120}
                placeholder="e.g. Neon Internet"
                className="w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="trainer-persona"
                className="block text-xs font-medium text-slate-700"
              >
                AI Role / Identity
              </label>
              <input
                id="trainer-persona"
                type="text"
                value={draftProfile.agentPersona}
                onChange={(e) =>
                  setDraftProfile((prev) => ({
                    ...prev,
                    agentPersona: e.target.value,
                  }))
                }
                maxLength={200}
                placeholder="e.g. Customer care & billing assistant"
                className="w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-slate-700">
              Speaking Style
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {SPEAKING_STYLES.map((style) => {
                const active = draftProfile.speakingStyle === style.id;
                return (
                  <button
                    key={style.id}
                    type="button"
                    onClick={() =>
                      setDraftProfile((prev) => ({
                        ...prev,
                        speakingStyle: style.id,
                      }))
                    }
                    className={`rounded-lg border px-3.5 py-2.5 text-left transition-colors cursor-pointer ${
                      active
                        ? 'border-slate-900 bg-slate-900 text-white'
                        : 'border-slate-200 bg-white text-slate-900 hover:bg-slate-50'
                    }`}
                  >
                    <div className="text-xs font-semibold">{style.label}</div>
                    <div
                      className={`mt-0.5 text-[11px] ${
                        active ? 'text-slate-300' : 'text-slate-500'
                      }`}
                    >
                      {style.hint}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="trainer-rules"
              className="block text-xs font-medium text-slate-700"
            >
              General Rules &amp; Do&apos;s / Don&apos;ts (সাধারণ নির্দেশনা)
            </label>
            <textarea
              id="trainer-rules"
              rows={3}
              value={draftProfile.generalRules}
              onChange={(e) =>
                setDraftProfile((prev) => ({
                  ...prev,
                  generalRules: e.target.value,
                }))
              }
              maxLength={2000}
              placeholder="e.g. সবসময় আসসালামু আলাইকুম দিয়ে কথা শুরু করবে। কখনো নিজে থেকে ডিসকাউন্ট দেবে না। কাস্টমার রাগ করলে শান্তভাবে কথা বলবে।"
              className="w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none leading-relaxed"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="trainer-fallback"
              className="block text-xs font-medium text-slate-700"
            >
              If Caller Asks Something Outside Trained Q&amp;A (তালিকার বাইরে প্রশ্ন করলে)
            </label>
            <textarea
              id="trainer-fallback"
              rows={2}
              value={draftProfile.fallbackInstruction}
              onChange={(e) =>
                setDraftProfile((prev) => ({
                  ...prev,
                  fallbackInstruction: e.target.value,
                }))
              }
              maxLength={500}
              placeholder="e.g. বলবে: বিষয়টি আমি আমাদের সাপোর্ট টিমকে জানিয়ে দিচ্ছি, অথবা চাইলে এখনই এজেন্টের সাথে কথা বলিয়ে দিচ্ছি।"
              className="w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none leading-relaxed"
            />
          </div>

          {profileError && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
              {profileError}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            {profileSaved ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                <Check className="h-3.5 w-3.5" />
                Business rules saved &amp; synced
              </span>
            ) : (
              <span className="text-xs text-slate-500">
                Changes apply automatically to incoming, outbound, and test calls.
              </span>
            )}

            <button
              type="submit"
              disabled={savingProfile}
              className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {savingProfile && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Save Business Rules
            </button>
          </div>
        </form>
      </section>

      {/* Section 4: ISP Packages & Coverage Areas */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              04. ISP Packages &amp; Coverage Areas
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Add your internet packages and fiber coverage zones. When a caller
              asks about pricing or whether your service is available in their
              area, the AI checks this list directly.
            </p>
          </div>
          <div className="text-xs text-slate-500 tabular-nums">
            <span className="font-semibold text-slate-900">
              {ispPackages.filter((p) => p.active).length}
            </span>{' '}
            active packages <span aria-hidden="true">·</span>{' '}
            <span className="font-semibold text-slate-900">
              {coverageAreas.length}
            </span>{' '}
            areas
          </div>
        </div>

        {/* Add Package Composer */}
        <form
          onSubmit={handleAddPackage}
          className="rounded-lg border border-slate-200 bg-slate-50/60 p-4 space-y-3"
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
            <Package className="h-3.5 w-3.5 text-slate-600" />
            Add Internet Package
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
            <input
              type="text"
              value={pkgName}
              onChange={(e) => setPkgName(e.target.value)}
              maxLength={80}
              placeholder="Package Name (e.g. Home Plus)"
              className="sm:col-span-3 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
            />
            <input
              type="text"
              value={pkgSpeed}
              onChange={(e) => setPkgSpeed(e.target.value)}
              maxLength={40}
              placeholder="Speed (e.g. 15 Mbps)"
              className="sm:col-span-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
            />
            <input
              type="text"
              value={pkgPrice}
              onChange={(e) => setPkgPrice(e.target.value)}
              maxLength={40}
              placeholder="Monthly Price (e.g. 700 BDT)"
              className="sm:col-span-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
            />
            <input
              type="text"
              value={pkgSetupFee}
              onChange={(e) => setPkgSetupFee(e.target.value)}
              maxLength={40}
              placeholder="Setup Fee (optional)"
              className="sm:col-span-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
            />
            <input
              type="text"
              value={pkgFeatures}
              onChange={(e) => setPkgFeatures(e.target.value)}
              maxLength={200}
              placeholder="Bonus / Notes (e.g. BDIX + Real IP)"
              className="sm:col-span-3 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            {ispPackages.length === 0 ? (
              <button
                type="button"
                disabled={savingCatalog}
                onClick={() => void handleLoadStarterPackages()}
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
              >
                Load 3 Starter Packages
              </button>
            ) : (
              <span className="text-[11px] text-slate-500">
                Up to 40 packages stored per workspace.
              </span>
            )}
            <button
              type="submit"
              disabled={savingCatalog}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              {savingCatalog ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Plus className="h-3.5 w-3.5" />
              )}
              Add Package
            </button>
          </div>
        </form>

        {/* Packages List */}
        {ispPackages.length > 0 && (
          <div className="rounded-lg border border-slate-200 divide-y divide-slate-200 overflow-hidden">
            {ispPackages.map((pkg) => (
              <div
                key={pkg.id}
                className={`px-4 py-3 flex flex-wrap items-center justify-between gap-3 ${
                  pkg.active ? 'bg-white' : 'bg-slate-50/70 opacity-60'
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold text-slate-900">
                      {pkg.name}
                    </span>
                    <span className="text-slate-300">·</span>
                    <span className="font-mono font-semibold tabular-nums text-slate-800">
                      {pkg.speedMbps}
                    </span>
                    <span className="text-slate-300">·</span>
                    <span className="font-mono font-semibold tabular-nums text-emerald-700">
                      {pkg.monthlyPrice}/mo
                    </span>
                    {pkg.setupFee && (
                      <>
                        <span className="text-slate-300">·</span>
                        <span className="text-slate-600">
                          Setup: {pkg.setupFee}
                        </span>
                      </>
                    )}
                    <span className="text-slate-300">·</span>
                    <span
                      className={
                        pkg.active
                          ? 'font-medium text-emerald-700'
                          : 'font-medium text-slate-500'
                      }
                    >
                      {pkg.active ? 'Active' : 'Paused'}
                    </span>
                  </div>
                  {pkg.features && (
                    <p className="mt-0.5 text-xs text-slate-500">
                      {pkg.features}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={savingCatalog}
                    onClick={() => void handleTogglePackageActive(pkg.id)}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    {pkg.active ? 'Pause' : 'Enable'}
                  </button>
                  <button
                    type="button"
                    disabled={savingCatalog}
                    onClick={() => void handleDeletePackage(pkg.id)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-red-600 hover:bg-red-50 hover:border-red-200 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Coverage Areas Editor */}
        <form onSubmit={handleSaveCoverageAreas} className="space-y-2.5">
          <label
            htmlFor="trainer-coverage-areas"
            className="flex items-center gap-1.5 text-xs font-semibold text-slate-800"
          >
            <MapPin className="h-3.5 w-3.5 text-slate-600" />
            Fiber Coverage Areas (comma or newline separated)
          </label>
          <textarea
            id="trainer-coverage-areas"
            rows={2}
            value={areasText}
            onChange={(e) => setAreasText(e.target.value)}
            placeholder="e.g. Mirpur 10, Mirpur 11, Kazipara, Shewrapara, Pallabi, Uttara Sector 10"
            className="w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none leading-relaxed"
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            {catalogSaved ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                <Check className="h-3.5 w-3.5" />
                {catalogSaved}
              </span>
            ) : (
              <span className="text-[11px] text-slate-500">
                AI uses check_packages_and_coverage during live calls to verify
                availability.
              </span>
            )}
            <button
              type="submit"
              disabled={savingCatalog}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-900 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              {savingCatalog && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Save Coverage Areas
            </button>
          </div>
        </form>

        {catalogError && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
            {catalogError}
          </div>
        )}
      </section>
    </div>
  );
}
