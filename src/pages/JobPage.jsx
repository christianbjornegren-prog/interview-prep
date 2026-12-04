import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams, useLocation } from 'react-router-dom'
import {
  collection,
  doc,
  getDocs,
  onSnapshot,
  orderBy,
  query,
  updateDoc,
} from 'firebase/firestore'
import { db, auth } from '../lib/firebase'
import { useUser } from '../components/AuthGate'
import {
  analyzeJobPosting,
  generateInterviewQuestions,
  generateTechnicalQuestions,
  sanitizeCompetencies,
} from '../lib/claude'
import {
  TECH_FOCUS,
  TRACKS,
  currentTechQuestions,
  findKrav,
  hasKravspec,
  kindLabel,
  kravspecSummary,
  normalizeTrack,
  trackForFocus,
} from '../lib/kravspec'
import JobKravspecCard from '../components/JobKravspecCard'
import {
  resolveRequirements,
  deriveGapBuckets,
  findInvalidRequirementValues,
} from '../lib/gapAnalysis'
import { parseJobDescription, resolveQuickFacts } from '../lib/jobDescription'
import {
  DEFAULT_LANGUAGE,
  LANGUAGE_LABEL,
  SUPPORTED_LANGUAGES,
  isEnglish,
  normalizeLanguage,
} from '../lib/language'
import StartInterviewButton from '../components/StartInterviewButton'
import { FEEDBACK_RETENTION_DAYS } from '../lib/retention'
import JobCvPicker from '../components/JobCvPicker'
import { createPendingCvStore, createUserCvStore } from '../lib/cvStore'
import { READINESS_MESSAGE, cvCompetencies, resolveJobCv, trainingReadiness } from '../lib/cvs'
import { useCvs } from '../lib/useCvs'
import { unlockAudio } from '../lib/audioUnlock'

const TABS = [
  { key: 'preparation', label: 'Förberedelse' },
  { key: 'history',     label: 'Historik' },
]

const FOCUS_TO_CATEGORY = {
  Erfarenhet: 'erfarenhet',
  Kompetens: 'kompetens',
  Situation: 'situation',
}

/**
 * Vilka frågor som ställs, givet konfigurationen. Samma funktion används av
 * förhandsvisningen och av starten, så det som visas är det som ställs.
 * Tekniska frågor ligger redan i prioritetsordning och filtreras inte på fokus.
 */
function selectInterviewQuestions(sourceQuestions, config) {
  const list = Array.isArray(sourceQuestions) ? sourceQuestions : []
  if (normalizeTrack(config.track) === TRACKS.TECHNICAL) return list.slice(0, config.numQuestions)
  const categoryKey = FOCUS_TO_CATEGORY[config.focus]
  const filtered = categoryKey ? list.filter((q) => q.category === categoryKey) : list
  const pool = filtered.length > 0 ? filtered : list
  return pool.slice(0, config.numQuestions)
}

// ── Page ─────────────────────────────────────────────────────────────────

export default function JobPage() {
  const { jobId } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const { role } = useUser()

  const targetUid = location.state?.targetUid ?? null
  const pendingEmail = location.state?.pendingEmail ?? null
  const uid = targetUid ?? auth.currentUser.uid
  const isSaljare = role === 'saljare'
  const isReadOnly = isSaljare || !!pendingEmail

  const [job, setJob] = useState(null)
  const [loading, setLoading] = useState(true)
  const [feedbacks, setFeedbacks] = useState([])
  const [loadingFeedbacks, setLoadingFeedbacks] = useState(true)
  const [activeTab, setActiveTab] = useState('preparation')
  const [archiving, setArchiving] = useState(false)
  const [refreshingGap, setRefreshingGap] = useState(false)
  const [refreshError, setRefreshError] = useState('')
  const [showConfig, setShowConfig] = useState(false)
  const [config, setConfig] = useState({
    numQuestions: 5,
    focus: 'Mix',
    difficulty: 'Standard',
    language: DEFAULT_LANGUAGE,
  })
  // Vad som förbereds just nu ('' = inget). Visas på startknappen och i
  // förhandsvisningen medan frågor skapas.
  const [preparing, setPreparing] = useState('')
  const [prepareError, setPrepareError] = useState('')

  // CV:n för uppdragets ägare. Uppdraget pekar ut EXAKT ETT av dem (cvId) –
  // analys, frågor och feedback bygger enbart på det.
  const cvStore = useMemo(
    () => (pendingEmail ? createPendingCvStore(pendingEmail) : createUserCvStore(uid)),
    [pendingEmail, uid]
  )
  const { cvs, loading: loadingCvs, reload: reloadCvs } = useCvs(cvStore)

  useEffect(() => {
    if (pendingEmail) {
      const unsub = onSnapshot(doc(db, 'pendingProfiles', pendingEmail), (snap) => {
        if (snap.exists()) {
          const found = (snap.data().jobs ?? []).find((j) => j.id === jobId)
          setJob(found ? { docId: jobId, ...found } : null)
        } else {
          setJob(null)
        }
        setLoading(false)
      })
      return unsub
    }
    const unsub = onSnapshot(doc(db, 'users', uid, 'jobs', jobId), (snap) => {
      setJob(snap.exists() ? { docId: snap.id, ...snap.data() } : null)
      setLoading(false)
    })
    return unsub
  }, [jobId, uid, pendingEmail])

  useEffect(() => {
    if (!jobId || isReadOnly) return
    getDocs(
      query(
        collection(db, 'users', uid, 'jobs', jobId, 'feedback'),
        orderBy('createdAt', 'desc')
      )
    )
      .then((snap) => {
        setFeedbacks(snap.docs.map((d) => ({ id: d.id, ...d.data() })))
        setLoadingFeedbacks(false)
      })
      .catch((err) => {
        console.error('Failed to load feedbacks:', err)
        setLoadingFeedbacks(false)
      })
  }, [jobId, uid, isSaljare])

  async function handleArchive() {
    if (!job) return
    setArchiving(true)
    try {
      await updateDoc(doc(db, 'users', uid, 'jobs', jobId), {
        archived: !job.archived,
      })
    } finally {
      setArchiving(false)
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16">
        <p className="text-sm" style={{ color: 'var(--color-text-secondary)' }}>Laddar uppdrag...</p>
      </div>
    )
  }

  if (!job) {
    return (
      <div className="space-y-4">
        <button
          onClick={() => navigate('/')}
          className="text-sm transition-colors"
          style={{ color: 'var(--color-text-secondary)' }}
          onMouseOver={(e) => (e.currentTarget.style.color = 'var(--color-text-primary)')}
          onMouseOut={(e) => (e.currentTarget.style.color = 'var(--color-text-secondary)')}
        >
          ← Tillbaka till alla uppdrag
        </button>
        <p className="text-sm" style={{ color: 'var(--color-feedback-error)' }}>
          Uppdraget hittades inte.
        </p>
      </div>
    )
  }

  const questions = job.questions ?? []
  const { status: cvStatus, cv: jobCv } = resolveJobCv(job, cvs)
  const readiness = trainingReadiness(job, cvs)
  // Medan CV:n laddas vet vi inte om träningen får starta – håll knappen
  // spärrad hellre än att låta den blinka till aktiv.
  const canStart = !loadingCvs && readiness.ready

  function startInterview() {
    if (!canStart) return
    setShowConfig(true)
  }

  const specAvailable = hasKravspec(job)

  // Svenska frågor finns sedan uppdraget skapades. Engelska genereras först när
  // någon faktiskt väljer engelska, och sparas bredvid de svenska (questionsEn)
  // – de svenska rörs aldrig, så äldre uppdrag är oförändrade.
  // Returnerar frågorna vid framgång, null vid fel. Returnerar dem direkt i
  // stället för att läsa job.questionsEn efteråt, eftersom onSnapshot inte
  // hunnit uppdatera `job` synkront efter skrivningen.
  async function ensureEnglishQuestions() {
    const existing = Array.isArray(job.questionsEn) ? job.questionsEn : []
    // Kräver BÅDE frågor och engelsk rolltitel. Uppdrag som fick questionsEn
    // innan jobTitleEn infördes genereras om en gång och fylls i – annars
    // skulle den engelska rösten läsa den svenska titeln för evigt.
    if (existing.length > 0 && job.jobTitleEn) return existing

    setPreparing('Skapar engelska frågor...')
    setPrepareError('')
    try {
      const result = await generateInterviewQuestions(
        job.rawJobText ?? job.summary ?? '',
        job.companyInfo ?? '',
        sanitizeCompetencies(cvCompetencies(jobCv)),
        'en'
      )
      await updateDoc(doc(db, 'users', uid, 'jobs', jobId), {
        questionsEn: result.questions,
        // Rolltiteln på engelska – läses upp i hälsningen så den engelska
        // rösten slipper uttala en svensk titel mitt i en engelsk mening.
        jobTitleEn: result.jobTitle || job.jobTitle || '',
      })
      return result.questions
    } catch (err) {
      console.error('Kunde inte generera engelska frågor:', err)
      setPrepareError(err.message ?? 'Kunde inte generera engelska frågor. Försök igen.')
      return null
    } finally {
      setPreparing('')
    }
  }

  // Tekniska frågor (Fokus "Teknisk") bygger på kravmallen. De skapas
  // normalt när kravmallen laddas upp. Saknas de – CV:t har bytts, eller
  // engelska har valts för första gången – skapas de här, på samma sätt som
  // de engelska frågorna. Returnerar frågorna, eller null vid fel.
  async function ensureTechQuestions(language) {
    const english = isEnglish(language)
    const field = english ? 'questionsTechEn' : 'questionsTech'
    // Frågor av en äldre utformning räknas som saknade och skapas om.
    const existing = currentTechQuestions(job[field])
    if (existing.length > 0 && (!english || job.jobTitleEn)) return existing

    setPreparing(english ? 'Skapar tekniska frågor på engelska...' : 'Skapar tekniska frågor...')
    setPrepareError('')
    try {
      const result = await generateTechnicalQuestions({
        kravspec: job.kravspec,
        jobText: job.rawJobText ?? '',
        jobTitle: job.jobTitle ?? '',
        company: job.company ?? '',
        competencies: cvCompetencies(jobCv),
        language,
      })
      await updateDoc(doc(db, 'users', uid, 'jobs', jobId), {
        [field]: result.questions,
        ...(english && !job.jobTitleEn ? { jobTitleEn: result.jobTitle || job.jobTitle || '' } : {}),
      })
      return result.questions
    } catch (err) {
      console.error('Kunde inte skapa tekniska frågor:', err)
      setPrepareError(err.message ?? 'Kunde inte skapa tekniska frågor. Försök igen.')
      return null
    } finally {
      setPreparing('')
    }
  }

  // Frågorna som gäller för vald intervjutyp och valt språk – skapar dem om
  // de saknas. Returnerar null vid fel.
  function ensureQuestions(track, language) {
    if (normalizeTrack(track) === TRACKS.TECHNICAL) return ensureTechQuestions(language)
    return isEnglish(language) ? ensureEnglishQuestions() : Promise.resolve(questions)
  }

  // Tekniskt spår = Fokus "Teknisk", och bara om uppdraget har en kravmall.
  const trackFor = (focus) => (specAvailable ? trackForFocus(focus) : TRACKS.GENERAL)

  // Genereringen sker när språket eller fokus VÄLJS, inte när intervjun
  // startar. Då syns väntan på rätt ställe och förhandsvisningen kan visa de
  // riktiga frågorna.
  function handleLanguageChange(value) {
    const lang = normalizeLanguage(value)
    setConfig((c) => ({ ...c, language: lang }))
    setPrepareError('')
    ensureQuestions(trackFor(config.focus), lang)
  }

  function handleFocusChange(focus) {
    if (focus === TECH_FOCUS && !specAvailable) return
    setConfig((c) => ({ ...c, focus }))
    setPrepareError('')
    ensureQuestions(trackFor(focus), config.language)
  }

  async function launchInterview() {
    // Sista spärren: utan kopplat CV startas ingen träning.
    if (!canStart) return
    // Måste ske HÄR, synkront i klicket och före första await: Safari och
    // iPhone spelar bara upp ljud som låsts upp av ett tryck. Se lib/audioUnlock.js.
    unlockAudio()
    const language = normalizeLanguage(config.language)
    const track = trackFor(config.focus)
    // Teknisk utan kravmall kan inte väljas, men ett kvarglömt val ska aldrig
    // ge en intervju utan frågor – fall tillbaka på Mix.
    const focus = config.focus === TECH_FOCUS && track !== TRACKS.TECHNICAL ? 'Mix' : config.focus

    const sourceQuestions = await ensureQuestions(track, language)
    if (!sourceQuestions) return

    const selectedQuestions = selectInterviewQuestions(sourceQuestions, { ...config, focus, track })
    navigate(`/intervju-tts/${jobId}`, {
      state: { ...config, focus, language, track, selectedQuestions },
    })
  }

  async function handleRefreshGap() {
    if (!job || refreshingGap || !jobCv) return
    setRefreshingGap(true)
    setRefreshError('')
    try {
      // Analysen görs mot det KOPPLADE CV:t – aldrig mot alla kompetenser.
      const latest = await cvStore.get(jobCv.id)
      const result = await analyzeJobPosting(
        job.rawJobText ?? job.summary ?? '',
        job.companyInfo ?? '',
        sanitizeCompetencies(cvCompetencies(latest ?? jobCv)),
        undefined,
        // Har uppdraget en kravmall utgår kravanalysen från den.
        { kravspec: specAvailable ? job.kravspec : null }
      )
      await updateDoc(doc(db, 'users', uid, 'jobs', jobId), {
        requirements: result.requirements ?? [],
        summary: result.summary ?? job.summary ?? '',
        sections: result.sections ?? [],
        quickFacts: result.quickFacts ?? null,
      })
    } catch (err) {
      console.error('Kunde inte uppdatera gap-analys:', err)
      setRefreshError(err.message ?? 'Kunde inte uppdatera analysen. Försök igen.')
    } finally {
      setRefreshingGap(false)
    }
  }

  const backPath = pendingEmail
    ? `/konsulter/pending/${encodeURIComponent(pendingEmail)}`
    : targetUid ? `/konsulter/${targetUid}` : '/'
  const backLabel = pendingEmail
    ? '← Tillbaka till väntande profil'
    : targetUid ? '← Tillbaka till konsultprofil' : '← Tillbaka till alla uppdrag'

  // I konfigurationsläget har skärmen sin EGEN tillbaka-länk och sin egen
  // startknapp. Sidans header-knapp och back-länk blir då dubbletter som bara
  // konkurrerar med det man faktiskt ska göra – dölj dem.
  const inConfig = !isReadOnly && showConfig

  return (
    // Desktop-first executive briefing: bryt ut ur appens smala max-w-5xl och
    // bli bredare (~1200px), centrerad. Gäller ENBART uppdragsvyn.
    <div className="relative left-1/2 -translate-x-1/2 w-[min(1200px,100vw-2rem)] desktop:w-[min(1200px,100vw-320px)] space-y-6">
      {/* Back – dold i konfigurationsläget, som har sin egen */}
      {!inConfig && (
        <button
          onClick={() => navigate(backPath)}
          className="text-sm transition-colors tap-target max-sm:-my-3"
          style={{ color: 'var(--color-text-secondary)' }}
          onMouseOver={(e) => (e.currentTarget.style.color = 'var(--color-text-primary)')}
          onMouseOut={(e) => (e.currentTarget.style.color = 'var(--color-text-secondary)')}
        >
          {backLabel}
        </button>
      )}

      {/* Header: titel + kund vänster, Starta höger */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div className="max-sm:min-w-0 max-sm:w-full">
          <h1 className="text-2xl font-medium text-text-primary tracking-tight max-sm:text-xl max-sm:break-words">
            {job.jobTitle || 'Namnlös roll'}
          </h1>
          {job.company && (
            <p className="text-sm mt-1" style={{ color: 'var(--color-text-secondary)' }}>
              {job.company}
            </p>
          )}
        </div>

        {!isReadOnly && !inConfig && (
          <div className="flex flex-col items-end gap-1.5 max-sm:w-full max-sm:items-stretch">
            <StartInterviewButton
              onClick={startInterview}
              disabled={!canStart}
            />
            {!loadingCvs && !readiness.ready && (
              <p className="text-xs max-w-[16rem] text-right max-sm:max-w-none max-sm:text-left" style={{ color: 'var(--color-text-secondary)' }}>
                {readiness.reason === 'no-questions'
                  ? READINESS_MESSAGE['no-questions']
                  : 'Koppla ett CV nedan för att kunna starta.'}
              </p>
            )}
          </div>
        )}
      </div>

      {/* CV för uppdraget – konsulten och säljaren kan båda koppla/byta.
          Dold i konfigurationsläget, där valet redan är gjort. */}
      {!inConfig && (
        loadingCvs ? (
          <p className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>Laddar CV...</p>
        ) : (
          <>
            <JobCvPicker
              job={job}
              cvs={cvs}
              store={cvStore}
              onChanged={reloadCvs}
              variant="banner"
            />
            <JobKravspecCard job={job} cv={jobCv} store={cvStore} />
          </>
        )
      )}

      {!isReadOnly && showConfig ? (
        <InterviewConfigScreen
          config={config}
          onChange={setConfig}
          questions={questions}
          onStart={launchInterview}
          onBack={() => setShowConfig(false)}
          preparing={preparing}
          prepareError={prepareError}
          onLanguageChange={handleLanguageChange}
          onFocusChange={handleFocusChange}
          englishQuestions={Array.isArray(job.questionsEn) ? job.questionsEn : []}
          techQuestions={currentTechQuestions(job.questionsTech)}
          techQuestionsEn={currentTechQuestions(job.questionsTechEn)}
          specAvailable={specAvailable}
        />
      ) : (
        <>
          {/* Tabs – only for konsult/admin */}
          {!isReadOnly && (
            <div className="border-b" style={{ borderColor: 'var(--color-border-default)' }}>
              <div className="flex gap-1">
                {TABS.map((tab) => (
                  <button
                    key={tab.key}
                    onClick={() => setActiveTab(tab.key)}
                    className="px-4 py-2.5 max-sm:py-3 text-sm font-medium transition-colors"
                    style={{
                      color: activeTab === tab.key ? 'var(--color-link-text)' : 'var(--color-text-secondary)',
                      borderBottom:
                        activeTab === tab.key
                          ? '2px solid var(--color-link-text)'
                          : '2px solid transparent',
                    }}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Tab content */}
          {(isReadOnly || activeTab === 'preparation') && (
            <PrepTab
              job={job}
              // "Uppdatera analys" writes the job doc, which a säljare/pending
              // viewer can't do (rules deny) and shouldn't trigger a Claude call
              // on someone else's data. Gate on the full read-only flag.
              onRefreshGap={isReadOnly || cvStatus !== 'linked' ? null : handleRefreshGap}
              refreshingGap={refreshingGap}
              refreshError={refreshError}
              cvLinked={cvStatus === 'linked'}
              loadingCvs={loadingCvs}
            />
          )}
          {!isReadOnly && activeTab === 'history' && (
            <HistoryTab
              feedbacks={feedbacks}
              loading={loadingFeedbacks}
              canStart={canStart}
              blockedMessage={loadingCvs || readiness.ready ? '' : READINESS_MESSAGE[readiness.reason]}
              onNavigate={(fId) => navigate(`/feedback/${jobId}/${fId}`)}
              onStartInterview={startInterview}
            />
          )}

          {/* Archive link – only for the job owner */}
          {!isReadOnly && (
            <div className="pt-6 border-t" style={{ borderColor: 'var(--color-border-default)' }}>
              <button
                onClick={handleArchive}
                disabled={archiving}
                className="text-xs transition-colors disabled:opacity-40 tap-target"
                style={{ color: 'var(--color-text-secondary)' }}
                onMouseOver={(e) => (e.currentTarget.style.color = 'var(--color-text-primary)')}
                onMouseOut={(e) => (e.currentTarget.style.color = 'var(--color-text-secondary)')}
              >
                {archiving
                  ? 'Sparar...'
                  : job.archived
                  ? 'Återställ uppdrag'
                  : 'Arkivera uppdrag'}
              </button>
            </div>
          )}

        </>
      )}
    </div>
  )
}

// ── Tab: Förberedelse ─────────────────────────────────────────────────────

// ── Wayfinding (ikon + färg per metric/sektion) ───────────────────────────
// Ikonbrickor: ljus bakgrund + mörk ikon (läsbart). Stora siffervärden i vyn
// använder semantiska feedback-tokens (--color-feedback-*), aldrig hårdkodade hex.

const WF = {
  coverage:   { badgeBg: 'var(--color-action-secondary-background-pressed)', iconColor: 'var(--color-accent-purple)', icon: (s) => <TiChartPie size={s} /> },
  prioritera: { badgeBg: 'var(--color-feedback-warning-background)', iconColor: 'var(--color-feedback-warning)', icon: (s) => <TiFlag size={s} /> },
  forbered:   { badgeBg: 'var(--color-background-tertiary)', iconColor: 'var(--color-text-secondary)', icon: (s) => <TiListCheck size={s} /> },
  styrkor:    { badgeBg: 'var(--color-feedback-success-background)', iconColor: 'var(--color-feedback-success)', icon: (s) => <TiStar size={s} /> },
}

function IconBadge({ bg, color, size = 32, children }) {
  return (
    <span
      className="inline-flex items-center justify-center rounded-lg shrink-0"
      style={{ width: size, height: size, backgroundColor: bg, color }}
    >
      {children}
    </span>
  )
}

function SectionHeading({ wf, title, count, titleColor }) {
  return (
    <div className="flex items-center gap-2.5 mb-3">
      <IconBadge bg={wf.badgeBg} color={wf.iconColor} size={28}>{wf.icon(16)}</IconBadge>
      <h3 className="text-sm font-medium" style={{ color: titleColor }}>
        {title}
        {count != null && <span className="font-normal" style={{ color: 'var(--color-text-secondary)' }}> · {count}</span>}
      </h3>
    </div>
  )
}

// Smooth-scrolla till en sektion och blinka kort (wayfinding från metric-korten)
function scrollToSection(id) {
  if (typeof document === 'undefined') return
  const el = document.getElementById(id)
  if (!el) return
  el.scrollIntoView({ behavior: 'smooth', block: 'start' })
  el.classList.remove('section-flash')
  void el.offsetWidth // restart animation
  el.classList.add('section-flash')
  window.setTimeout(() => el.classList.remove('section-flash'), 1300)
}

function DescriptionView({ blocks }) {
  return (
    <div className="space-y-2">
      {blocks.map((b, i) => {
        if (b.type === 'heading') {
          return <p key={i} className="text-sm font-semibold text-text-primary mt-4 mb-1">{b.text}</p>
        }
        if (b.type === 'list') {
          return (
            <ul key={i} className="space-y-0.5 my-1">
              {b.items.map((it, j) => (
                <li key={j} className="flex gap-2 text-sm leading-relaxed" style={{ color: 'var(--color-text-primary)' }}>
                  <span className="shrink-0 mt-0.5" style={{ color: 'var(--color-accent-purple)' }}>•</span>
                  {it}
                </li>
              ))}
            </ul>
          )
        }
        return (
          <p key={i} className="text-sm leading-relaxed whitespace-pre-line" style={{ color: 'var(--color-text-primary)' }}>
            {b.text}
          </p>
        )
      })}
    </div>
  )
}

function PrepTab({ job, onRefreshGap, refreshingGap, refreshError, cvLinked, loadingCvs }) {
  const requirements = resolveRequirements(job)
  const buckets = deriveGapBuckets(requirements)
  // Skydd mot TYST degradering: värden utanför den svenska värdemängden
  // normaliseras bort av deriveGapBuckets och skulle annars visa en helt
  // normal men felaktig sida (0 % täckning, tomma styrkor).
  const invalidValues = findInvalidRequirementValues(requirements)
  const hasReqs = buckets.total > 0
  const metrics = {
    coveragePct: Math.round(buckets.coverage * 100),
    strong: buckets.styrkor.length,
    total: buckets.total,
    prioritize: buckets.prioritera.length,
    prepare: buckets.förbered.length,
    strengths: buckets.styrkor.length,
  }

  // Kravmallen (om uppdraget har en). Krav i analysen pekar tillbaka på
  // kravmallens rader via `ref` – saknas ref eller kravmall visas ingen märkning.
  const spec = hasKravspec(job) ? job.kravspec : null

  const sections = Array.isArray(job.sections) ? job.sections : []
  const rawText = job.rawJobText || job.description || job.jobDescription || ''
  const descBlocks = useMemo(() => parseJobDescription(rawText), [rawText])
  const quickFacts = resolveQuickFacts(job)
  const summary = (job.summary ?? '').trim()
  const hasDescription = sections.length > 0 || descBlocks.length > 0

  return (
    <div className="space-y-8">
      {/* b. AI-summering + refresh */}
      <div className="flex items-start justify-between gap-6 max-sm:flex-col max-sm:gap-2">
        {summary
          ? <p className="text-sm leading-relaxed max-w-3xl" style={{ color: 'var(--color-text-primary)' }}>{summary}</p>
          : <span />}
        {onRefreshGap && (
          <button
            onClick={onRefreshGap}
            disabled={refreshingGap}
            className="text-xs transition-colors disabled:opacity-40 shrink-0 tap-target"
            style={{ color: 'var(--color-text-secondary)' }}
            onMouseOver={(e) => !refreshingGap && (e.currentTarget.style.color = 'var(--color-text-primary)')}
            onMouseOut={(e) => (e.currentTarget.style.color = 'var(--color-text-secondary)')}
          >
            🔄 Uppdatera analys
          </button>
        )}
      </div>

      {refreshError && !refreshingGap && (
        <p className="text-xs" style={{ color: 'var(--color-feedback-error)' }}>
          {refreshError}
        </p>
      )}

      {cvLinked && invalidValues.length > 0 && !refreshingGap && (
        <div
          className="rounded-xl border p-4"
          style={{ backgroundColor: 'var(--color-feedback-warning-background)', borderColor: 'color-mix(in srgb, var(--color-feedback-warning) 40%, transparent)' }}
        >
          <p className="text-sm font-semibold" style={{ color: 'var(--color-feedback-warning)' }}>
            Analysen kunde inte tolkas korrekt
          </p>
          <p className="text-sm mt-1" style={{ color: 'var(--color-text-primary)' }}>
            {invalidValues.length} värde{invalidValues.length === 1 ? '' : 'n'} i
            kravanalysen känns inte igen, vilket gör siffrorna nedan
            missvisande. Kör “🔄 Uppdatera analys” för att generera om den.
          </p>
        </div>
      )}

      {refreshingGap && (
        <p className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
          Analyserar mot det kopplade CV:t...
        </p>
      )}

      {/* c. quick facts som pills */}
      {quickFacts.length > 0 && <QuickFactPills facts={quickFacts} />}

      {loadingCvs ? null : !cvLinked ? (
        // Matchningen är personlig – utan CV finns inget att matcha mot.
        // (Äldre uppdrag kan ha en analys mot den gamla samlade banken; den
        // visas inte, eftersom den inte gäller något specifikt CV.)
        <p className="text-sm" style={{ color: 'var(--color-text-secondary)' }}>
          Kravtäckning, styrkor och vad du ska förbereda visas så snart ett CV är kopplat.
        </p>
      ) : hasReqs ? (
        <>
          {/* d. metric-rad */}
          <MetricRow metrics={metrics} onJump={scrollToSection} />

          {/* e. prioritera, f. förbered, g. styrkor – allt fullbredd */}
          <section id="sec-prioritera" className="scroll-mt-4 max-desktop:scroll-mt-20">
            <PrioritizeSection items={buckets.prioritera} spec={spec} />
          </section>
          <section id="sec-forbered" className="scroll-mt-4 max-desktop:scroll-mt-20">
            <PrepareSection items={buckets.förbered} spec={spec} />
          </section>
          <section id="sec-styrkor" className="scroll-mt-4 max-desktop:scroll-mt-20">
            <StrengthsSection items={buckets.styrkor} />
          </section>
        </>
      ) : !refreshingGap ? (
        <p className="text-sm" style={{ color: 'var(--color-text-secondary)' }}>
          Ingen analys tillgänglig än.
        </p>
      ) : null}

      {/* Kravmallen: de formella kraven och hur de besvarats i anbudet */}
      {spec && (
        <section id="sec-kravmall" className="scroll-mt-4 max-desktop:scroll-mt-20 pt-6 border-t" style={{ borderColor: 'var(--color-border-default)' }}>
          <KravspecSection spec={spec} />
        </section>
      )}

      {/* h. hela uppdragsbeskrivningen längst ned */}
      {hasDescription && (
        <section id="sec-beskrivning" className="scroll-mt-4 max-desktop:scroll-mt-20 pt-6 border-t" style={{ borderColor: 'var(--color-border-default)' }}>
          <SectionLabel>Hela uppdragsbeskrivningen</SectionLabel>
          {sections.length > 0 ? (
            <StructuredSections sections={sections} />
          ) : (
            <DescriptionView blocks={descBlocks} />
          )}
        </section>
      )}
    </div>
  )
}

// ── d. Metric-rad (klickbara wayfinding-kort) ─────────────────────────────

function MetricRow({ metrics, onJump }) {
  const { coveragePct, strong, total, prioritize, prepare, strengths } = metrics
  return (
    <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
      <MetricCard
        wf={WF.coverage} label="Kravtäckning" value={`${coveragePct}%`}
        valueColor="var(--color-accent-purple)" sub={`${strong} av ${total} krav starkt matchade`}
        onActivate={() => onJump('sec-beskrivning')}
      >
        <div className="mt-2 w-full rounded-full h-1.5" style={{ backgroundColor: 'var(--color-background-tertiary)' }}>
          <div className="h-1.5 rounded-full transition-all duration-500" style={{ width: `${coveragePct}%`, backgroundColor: 'var(--color-accent-purple)' }} />
        </div>
      </MetricCard>
      <MetricCard
        wf={WF.prioritera} label="Att prioritera" value={prioritize}
        valueColor="var(--color-feedback-warning)" sub="svag matchning på viktiga krav"
        onActivate={() => onJump('sec-prioritera')}
      />
      <MetricCard
        wf={WF.forbered} label="Att förbereda" value={prepare}
        valueColor="var(--color-text-primary)" sub="delvis matchning"
        onActivate={() => onJump('sec-forbered')}
      />
      <MetricCard
        wf={WF.styrkor} label="Dina styrkor" value={strengths}
        valueColor="var(--color-feedback-success)" sub="stark matchning"
        onActivate={() => onJump('sec-styrkor')}
      />
    </div>
  )
}

function MetricCard({ wf, label, value, valueColor, sub, onActivate, children }) {
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`${label}: ${value}. Hoppa till sektionen.`}
      onClick={onActivate}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onActivate() } }}
      className="rounded-xl border p-4 cursor-pointer transition-colors focus:outline-none focus:ring-2 focus:ring-focus-ring"
      style={{ backgroundColor: 'var(--color-background-primary)', borderColor: 'var(--color-border-default)' }}
      onMouseOver={(e) => (e.currentTarget.style.borderColor = 'var(--color-link-text)')}
      onMouseOut={(e) => (e.currentTarget.style.borderColor = 'var(--color-border-default)')}
    >
      <div className="flex items-start justify-between">
        <IconBadge bg={wf.badgeBg} color={wf.iconColor} size={32}>{wf.icon(18)}</IconBadge>
        <TiChevronDown size={16} color="var(--color-text-secondary)" />
      </div>
      <p className="text-xs font-medium mt-3" style={{ color: 'var(--color-text-secondary)' }}>{label}</p>
      <p className="text-3xl font-bold mt-0.5" style={{ color: valueColor }}>{value}</p>
      {children}
      {sub && <p className="text-xs mt-1.5" style={{ color: 'var(--color-text-secondary)' }}>{sub}</p>}
    </div>
  )
}

// ── c. Quick facts pills ──────────────────────────────────────────────────

function QuickFactPills({ facts }) {
  return (
    <div className="flex flex-wrap gap-2">
      {facts.map((f, i) => (
        <span
          key={i}
          className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-full"
          style={{ backgroundColor: 'var(--color-background-primary)', border: '1px solid var(--color-border-default)' }}
        >
          <span className="font-medium" style={{ color: 'var(--color-text-secondary)' }}>{f.label}:</span>
          <span style={{ color: 'var(--color-text-primary)' }}>{f.value}</span>
        </span>
      ))}
    </div>
  )
}

// ── e. Prioritera dessa ───────────────────────────────────────────────────

function MetaPill({ label, value }) {
  return (
    <span
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full"
      style={{ backgroundColor: 'var(--color-background-primary)', border: '1px solid var(--color-border-default)' }}
    >
      <span style={{ color: 'var(--color-text-secondary)' }}>{label}:</span>
      <span className="font-medium" style={{ color: 'var(--color-text-primary)' }}>{value}</span>
    </span>
  )
}

function PrioritizeSection({ items, spec }) {
  return (
    <div>
      <SectionHeading wf={WF.prioritera} title="Prioritera dessa" count={items.length} titleColor="var(--color-feedback-warning)" />
      {items.length === 0 ? (
        <div className="rounded-xl border p-4" style={{ backgroundColor: 'var(--color-feedback-success-background)', borderColor: 'color-mix(in srgb, var(--color-feedback-success) 30%, transparent)' }}>
          <p className="text-sm" style={{ color: 'var(--color-feedback-success)' }}>
            Stark matchning – inget kritiskt att prioritera inför det här uppdraget.
          </p>
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {items.map((r, i) => (
            <div
              key={i}
              className="rounded-xl border p-4 space-y-3"
              style={{ backgroundColor: 'var(--color-feedback-warning-background)', borderColor: 'color-mix(in srgb, var(--color-feedback-warning) 40%, transparent)' }}
            >
              <p className="text-base text-text-primary" style={{ fontWeight: 500 }}>{r.requirement}</p>
              <div className="flex flex-wrap gap-2 text-xs">
                <MetaPill label="Krav" value={r.importance} />
                <MetaPill label="Din matchning" value={r.match} />
                {findKrav(spec, r.ref) && <MetaPill label="Kravmall" value={kindLabel(findKrav(spec, r.ref))} />}
              </div>
              {r.howToAddress && (
                <div className="rounded-lg p-3" style={{ backgroundColor: 'var(--color-background-primary)', border: '1px solid var(--color-border-default)' }}>
                  <p className="text-xs font-semibold mb-1" style={{ color: 'var(--color-feedback-warning)' }}>Så här hanterar du det:</p>
                  <p className="text-sm leading-relaxed" style={{ color: 'var(--color-text-primary)' }}>{r.howToAddress}</p>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ── f. Förbered dig på (neutral, ingen varningsfärg) ──────────────────────

function PrepareSection({ items, spec }) {
  return (
    <div>
      <SectionHeading wf={WF.forbered} title="Förbered dig på" count={items.length} titleColor="var(--color-text-primary)" />
      {items.length === 0 ? (
        <p className="text-sm" style={{ color: 'var(--color-text-secondary)' }}>Inget extra att förbereda just nu.</p>
      ) : (
        <ul className="grid gap-2 md:grid-cols-2">
          {items.map((r, i) => (
            <li
              key={i}
              className="flex items-center gap-3 rounded-lg p-3"
              style={{ backgroundColor: 'var(--color-background-primary)', border: '1px solid var(--color-border-default)' }}
            >
              <span className="text-sm text-text-primary flex-1 min-w-0">
                {r.requirement}
                {findKrav(spec, r.ref) && (
                  <span className="block text-xs mt-0.5" style={{ color: 'var(--color-text-secondary)' }}>
                    Kravmall: {kindLabel(findKrav(spec, r.ref))}
                  </span>
                )}
              </span>
              <span
                className="text-xs font-medium px-2 py-0.5 rounded-full shrink-0"
                style={{ backgroundColor: 'var(--color-tag-neutral-background)', color: 'var(--color-text-secondary)', border: '1px solid var(--color-border-default)' }}
              >
                {r.match === 'delvis' ? 'Delvis' : 'Låg vikt'}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// ── g. Dina styrkor (chip-moln, alltid synligt) ───────────────────────────

function StrengthsSection({ items }) {
  return (
    <div>
      <SectionHeading wf={WF.styrkor} title="Dina styrkor" count={items.length} titleColor="var(--color-feedback-success)" />
      {items.length === 0 ? (
        <p className="text-sm" style={{ color: 'var(--color-text-secondary)' }}>Inga starkt matchade krav ännu.</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {items.map((r, i) => (
            <span
              key={i}
              className="inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full max-sm:rounded-xl max-sm:text-left"
              style={{ backgroundColor: 'var(--color-feedback-success-background)', color: 'var(--color-feedback-success)', border: '1px solid color-mix(in srgb, var(--color-feedback-success) 30%, transparent)' }}
            >
              <TiCheck size={12} color="var(--color-feedback-success)" />
              {r.requirement}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

// ── Kravmallen: formella krav och svaren i anbudet ────────────────────────
// Konsulten har ofta inte själv fyllt i mallen – här står vad som angetts för
// hens räkning, så att hen kan stå för det i rummet. Neutral, ingen varningsfärg.

function KravspecSection({ spec }) {
  const [open, setOpen] = useState(false)
  const s = kravspecSummary(spec)
  return (
    <div>
      <div className="flex items-start justify-between gap-4 flex-wrap mb-3">
        <div>
          <SectionLabel noMargin>Kravmallen</SectionLabel>
          <p className="text-sm mt-1" style={{ color: 'var(--color-text-secondary)' }}>
            {s.total} krav{s.answered > 0 ? ' – med svaren som angetts i anbudet. Det är dem en tekniker utgår från.' : '.'}
          </p>
        </div>
        <button
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="text-sm text-link-text hover:underline tap-target shrink-0"
        >
          {open ? 'Dölj kraven' : 'Visa kraven'}
        </button>
      </div>
      {open && (
        <ul className="space-y-2">
          {spec.requirements.map((k) => (
            <li
              key={k.id}
              className="rounded-lg p-4 space-y-2"
              style={{ backgroundColor: 'var(--color-background-primary)', border: '1px solid var(--color-border-default)' }}
            >
              <div className="flex items-start justify-between gap-3">
                <p className="text-sm text-text-primary" style={{ fontWeight: 500 }}>{k.requirement}</p>
                <span
                  className="text-xs font-medium px-2 py-0.5 rounded-full shrink-0 whitespace-nowrap"
                  style={{ backgroundColor: 'var(--color-tag-neutral-background)', color: 'var(--color-text-secondary)', border: '1px solid var(--color-border-default)' }}
                >
                  {kindLabel(k)}
                </span>
              </div>
              {k.response ? (
                <p className="text-sm leading-relaxed" style={{ color: 'var(--color-text-primary)' }}>
                  <span className="text-xs font-semibold" style={{ color: 'var(--color-text-secondary)' }}>Svar i kravmallen: </span>
                  {k.response}
                </p>
              ) : (
                <p className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
                  {k.fulfilled === 'ej angivet' ? 'Inget svar ifyllt i kravmallen.' : `Svar i kravmallen: ${k.fulfilled === 'ja' ? 'Ja' : 'Nej'}`}
                </p>
              )}
            </li>
          ))}
          {spec.personalTraits?.length > 0 && (
            <li className="text-sm pt-1" style={{ color: 'var(--color-text-secondary)' }}>
              Personliga egenskaper som efterfrågas: {spec.personalTraits.join(', ')}.
            </li>
          )}
        </ul>
      )}
    </div>
  )
}

// ── Structured description (from AI sections) ──────────────────────────────

function StructuredSections({ sections }) {
  return (
    <div className="space-y-4">
      {sections.map((sec, i) => (
        <div key={i}>
          {sec.heading && (
            <p className="text-sm font-semibold text-text-primary mb-1">{sec.heading}</p>
          )}
          {Array.isArray(sec.points) && sec.points.length > 0 && (
            <ul className="space-y-0.5">
              {sec.points.map((pt, j) => (
                <li key={j} className="flex gap-2 text-sm leading-relaxed" style={{ color: 'var(--color-text-primary)' }}>
                  <span className="shrink-0 mt-0.5" style={{ color: 'var(--color-accent-purple)' }}>•</span>
                  {pt}
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </div>
  )
}

// ── Tab: Historik ─────────────────────────────────────────────────────────

function HistoryTab({ feedbacks, loading, canStart, blockedMessage, onNavigate, onStartInterview }) {
  if (loading) {
    return (
      <p className="text-sm" style={{ color: 'var(--color-text-secondary)' }}>
        Laddar...
      </p>
    )
  }

  if (feedbacks.length === 0) {
    return (
      <div className="text-center py-8 space-y-4">
        <p className="text-sm" style={{ color: 'var(--color-text-secondary)' }}>
          Du har inte tränat på detta uppdrag ännu. Starta din första intervju!
        </p>
        <div className="flex justify-center">
          <StartInterviewButton onClick={onStartInterview} disabled={!canStart} />
        </div>
        {blockedMessage && (
          <p className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>{blockedMessage}</p>
        )}
      </div>
    )
  }

  return (
    <ul className="space-y-2">
      {feedbacks.map((feedback) => {
        const scoreColor =
          feedback.overallScore >= 8
            ? 'var(--color-feedback-success)'
            : feedback.overallScore >= 6
            ? 'var(--color-feedback-warning)'
            : 'var(--color-feedback-error)'

        return (
          <li key={feedback.id}>
            <button
              onClick={() => onNavigate(feedback.id)}
              className="w-full text-left rounded-xl border p-4 transition-colors flex items-center justify-between gap-4"
              style={{ backgroundColor: 'var(--color-background-primary)', borderColor: 'var(--color-border-default)' }}
              onMouseOver={(e) => (e.currentTarget.style.borderColor = 'var(--color-link-text)')}
              onMouseOut={(e) => (e.currentTarget.style.borderColor = 'var(--color-border-default)')}
            >
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <p className="text-sm text-text-primary">
                    {feedback.createdAt
                      ? new Date(feedback.createdAt.toDate()).toLocaleDateString(
                          'sv-SE',
                          { year: 'numeric', month: 'long', day: 'numeric' }
                        )
                      : 'Datum okänt'}
                  </p>
                  {feedback.sharedWithSeller && (
                    <span
                      className="text-xs font-medium px-2 py-0.5 rounded-full shrink-0"
                      style={{ backgroundColor: 'var(--color-feedback-info-background)', color: 'var(--color-feedback-info)', border: '1px solid color-mix(in srgb, var(--color-feedback-info) 30%, transparent)' }}
                      title="Delad med din säljare"
                    >
                      Delad
                    </span>
                  )}
                  {isEnglish(feedback.language) && (
                    <span
                      className="text-xs font-medium px-2 py-0.5 rounded-full shrink-0"
                      style={{ backgroundColor: 'var(--color-action-secondary-background-hover)', color: 'var(--color-text-primary)', border: '1px solid color-mix(in srgb, var(--color-accent-purple) 30%, transparent)' }}
                      title="Intervjun hölls på engelska"
                    >
                      EN
                    </span>
                  )}
                  {normalizeTrack(feedback.track) === TRACKS.TECHNICAL && (
                    <span
                      className="text-xs font-medium px-2 py-0.5 rounded-full shrink-0"
                      style={{ backgroundColor: 'var(--color-action-secondary-background-hover)', color: 'var(--color-text-primary)', border: '1px solid color-mix(in srgb, var(--color-accent-purple) 30%, transparent)' }}
                      title="Teknisk intervju utifrån kravmallen"
                    >
                      Teknisk
                    </span>
                  )}
                </div>
                {feedback.interviewer && (
                  <p className="text-xs mt-1" style={{ color: 'var(--color-text-secondary)' }}>
                    Intervjuare: {feedback.interviewer}
                  </p>
                )}
              </div>
              <div
                className="flex items-center justify-center rounded-full shrink-0"
                style={{
                  width: 48,
                  height: 48,
                  backgroundColor: `color-mix(in srgb, ${scoreColor} 12%, transparent)`,
                  border: `2px solid ${scoreColor}`,
                }}
              >
                <span
                  className="text-lg font-bold"
                  style={{ color: scoreColor }}
                >
                  {feedback.overallScore}
                </span>
              </div>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

// ── Interview Config Screen ───────────────────────────────────────────────

const CAT_META = {
  erfarenhet: { label: 'Erfarenhet', color: 'var(--color-tag-purple-1)' },
  kompetens:  { label: 'Kompetens',  color: 'var(--color-tag-purple-1)' },
  situation:  { label: 'Situation',  color: 'var(--color-tag-orange-1)' },
  motivation: { label: 'Motivation', color: 'var(--color-tag-purple-2)' },
}

const DIFFICULTY_COLOR = {
  Avslappnad: 'var(--color-feedback-success)',
  Standard:   'var(--color-text-secondary)',
  Hård:       'var(--color-feedback-error)',
}

function OptionGroup({ label, options, value, onChange, renderLabel = (o) => o, disabledOptions = [], hint }) {
  return (
    <div className="space-y-2">
      <p className="text-xs font-semibold uppercase tracking-widest" style={{ color: 'var(--color-accent-purple)' }}>
        {label}
      </p>
      <div className="flex flex-wrap gap-2">
        {options.map((opt) => (
          <button
            key={opt}
            onClick={() => onChange(opt)}
            disabled={disabledOptions.includes(opt)}
            className="px-4 py-2 max-sm:py-3 rounded-lg text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            style={
              value === opt
                ? { backgroundColor: 'var(--color-action-primary-background)', color: 'var(--color-action-primary-text)' }
                : { backgroundColor: 'var(--color-background-tertiary)', color: 'var(--color-text-secondary)' }
            }
          >
            {renderLabel(opt)}
          </button>
        ))}
      </div>
      {hint && (
        <p className="text-xs leading-relaxed" style={{ color: 'var(--color-text-secondary)' }}>{hint}</p>
      )}
    </div>
  )
}

function InterviewConfigScreen({
  config, onChange, questions, onStart, onBack,
  preparing, prepareError, onLanguageChange, onFocusChange, englishQuestions,
  techQuestions, techQuestionsEn, specAvailable,
}) {
  // Förhandsvisningen visar de frågor som FAKTISKT kommer att ställas.
  const english = isEnglish(config.language)
  // "Teknisk" under Fokus = frågor utifrån kravmallen. Övriga fokus är den
  // vanliga intervjun, exakt som förut.
  const technical = specAvailable && config.focus === TECH_FOCUS
  const sourceQuestions = technical
    ? (english ? techQuestionsEn : techQuestions)
    : (english ? englishQuestions : questions)
  const previewQuestions = selectInterviewQuestions(sourceQuestions, {
    ...config,
    focus: technical || config.focus !== TECH_FOCUS ? config.focus : 'Mix',
    track: technical ? TRACKS.TECHNICAL : TRACKS.GENERAL,
  })
  const diffColor = DIFFICULTY_COLOR[config.difficulty] ?? 'var(--color-text-secondary)'

  return (
    <div className="space-y-6">
      {/* Back */}
      <button
        onClick={onBack}
        className="text-sm transition-colors tap-target max-sm:-my-3"
        style={{ color: 'var(--color-text-secondary)' }}
        onMouseOver={(e) => (e.currentTarget.style.color = 'var(--color-text-primary)')}
        onMouseOut={(e) => (e.currentTarget.style.color = 'var(--color-text-secondary)')}
      >
        ← Tillbaka
      </button>

      <h2 className="text-xl font-medium text-text-primary tracking-tight">Konfigurera intervjun</h2>

      <div className="grid gap-8 md:grid-cols-2">
        {/* Left – settings */}
        <div className="space-y-6">
          <OptionGroup
            label="Antal frågor"
            options={[3, 5, 8]}
            value={config.numQuestions}
            onChange={(v) => onChange((c) => ({ ...c, numQuestions: v }))}
          />
          {/* Teknisk = frågor utifrån uppdragets kravmall. Utan kravmall är
              valet synligt men låst, så att det går att upptäcka. */}
          <OptionGroup
            label="Fokus"
            options={['Mix', 'Erfarenhet', 'Kompetens', 'Situation', TECH_FOCUS]}
            value={config.focus}
            onChange={onFocusChange}
            disabledOptions={specAvailable ? [] : [TECH_FOCUS]}
            hint={
              !specAvailable
                ? 'Teknisk bygger på uppdragets kravmall. Ladda upp den på uppdragssidan för att låsa upp valet.'
                : technical
                ? 'Tekniskt inriktade frågor utifrån uppdragets kravmall.'
                : ''
            }
          />
          <OptionGroup
            label="Svårighetsgrad"
            options={['Avslappnad', 'Standard', 'Hård']}
            value={config.difficulty}
            onChange={(v) => onChange((c) => ({ ...c, difficulty: v }))}
          />
          <OptionGroup
            label="Språk"
            options={SUPPORTED_LANGUAGES}
            value={config.language}
            onChange={onLanguageChange}
            renderLabel={(o) => LANGUAGE_LABEL[o]}
          />
          {prepareError && (
            <p className="text-xs" style={{ color: 'var(--color-feedback-error)' }}>
              {prepareError}
            </p>
          )}
          <StartInterviewButton
            onClick={onStart}
            label="Starta intervju"
            disabled={previewQuestions.length === 0}
            loading={!!preparing}
            loadingLabel={preparing || 'Förbereder...'}
            fullWidth
          />
          <div
            className="flex items-start gap-3 rounded-lg border p-4"
            style={{ backgroundColor: 'var(--color-background-primary)', borderColor: 'var(--color-border-default)' }}
          >
            <span className="mt-0.5"><TiLock size={18} color="var(--color-text-primary)" /></span>
            <div className="space-y-1 text-sm leading-relaxed" style={{ color: 'var(--color-text-secondary)' }}>
              <p className="font-medium text-text-primary">Din träning stannar hos dig</p>
              <p>
                Ljudet sparas aldrig och dina svar lagras inte – de används bara för att ta fram
                din feedback. Feedbacken syns bara för dig, delas bara om du själv väljer det och
                raderas automatiskt efter {FEEDBACK_RETENTION_DAYS} dagar.
              </p>
              <Link to="/om" className="tap-target inline-block text-link-text hover:underline">
                Så hanteras din data →
              </Link>
            </div>
          </div>
        </div>

        {/* Right – question preview */}
        <div className="space-y-3">
          <p className="text-xs font-semibold uppercase tracking-widest" style={{ color: 'var(--color-accent-purple)' }}>
            Frågor som ingår ({previewQuestions.length})
          </p>
          {preparing ? (
            <div
              className="flex items-center gap-3 rounded-lg border p-4"
              style={{ backgroundColor: 'var(--color-background-primary)', borderColor: 'var(--color-border-default)' }}
            >
              <Spinner />
              <div>
                <p className="text-sm text-text-primary">{preparing}</p>
                <p className="text-xs mt-0.5" style={{ color: 'var(--color-text-secondary)' }}>
                  Det tar en liten stund. De sparas och återanvänds nästa gång.
                </p>
              </div>
            </div>
          ) : previewQuestions.length === 0 ? (
            <p className="text-sm" style={{ color: 'var(--color-text-secondary)' }}>
{technical ? 'De tekniska frågorna är inte skapade än. Tryck på Teknisk igen för att skapa dem.' : 'Inga frågor matchar valt fokus.'}
            </p>
          ) : (
            <ul className="space-y-2">
              {previewQuestions.map((q, i) => {
                const cat = technical
                  ? { label: 'Teknisk', color: 'var(--color-tag-teal-1)' }
                  : CAT_META[q.category]
                return (
                  <li
                    key={i}
                    className="rounded-lg border p-3 space-y-2"
                    style={{ backgroundColor: 'var(--color-background-primary)', borderColor: 'var(--color-border-default)' }}
                  >
                    <div className="flex items-center gap-2">
                      {cat && (
                        <span
                          className="text-xs font-medium px-2 py-0.5 rounded-full"
                          style={{ backgroundColor: cat.color, color: 'var(--color-tag-text)' }}
                        >
                          {cat.label}
                        </span>
                      )}
                      <span
                        className="text-xs font-medium px-2 py-0.5 rounded-full"
                        style={{ backgroundColor: `color-mix(in srgb, ${diffColor} 12%, transparent)`, color: diffColor }}
                      >
                        {config.difficulty}
                      </span>
                    </div>
                    <p className="text-sm text-text-primary leading-relaxed">{q.question}</p>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}

// ── Helpers ───────────────────────────────────────────────────────────────

function Spinner() {
  return (
    <span
      className="inline-block shrink-0 animate-spin rounded-full"
      style={{
        width: 16,
        height: 16,
        border: '2px solid currentColor',
        borderTopColor: 'transparent',
      }}
      aria-hidden="true"
    />
  )
}

function SectionLabel({ children, noMargin }) {
  return (
    <p
      className={`text-xs font-semibold uppercase tracking-widest${noMargin ? '' : ' mb-3'}`}
      style={{ color: 'var(--color-accent-purple)' }}
    >
      {children}
    </p>
  )
}

// ── Icons (Tabler-stil, stroke=currentColor så de ärver brickans färg) ─────

function Svg({ size = 16, color = 'currentColor', children }) {
  return (
    <svg
      width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
      className="shrink-0"
    >
      {children}
    </svg>
  )
}

function TiChartPie({ size, color }) {
  return (
    <Svg size={size} color={color}>
      <path d="M10 3.2a9 9 0 1 0 10.8 10.8a1 1 0 0 0 -1 -1h-6.8a1 1 0 0 1 -1 -1v-7a.9 .9 0 0 0 -1 -.8" />
      <path d="M15 3.5a9 9 0 0 1 5.5 5.5h-4.5a1 1 0 0 1 -1 -1z" />
    </Svg>
  )
}

function TiLock({ size, color }) {
  return (
    <Svg size={size} color={color}>
      <path d="M5 13a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2v6a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2z" />
      <path d="M8 11v-4a4 4 0 1 1 8 0v4" />
    </Svg>
  )
}

function TiFlag({ size, color }) {
  return (
    <Svg size={size} color={color}>
      <path d="M5 21V4" />
      <path d="M5 4h12l-2.5 4 2.5 4H5" />
    </Svg>
  )
}

function TiListCheck({ size, color }) {
  return (
    <Svg size={size} color={color}>
      <path d="M4 5.5l1.5 1.5l2.5 -2.5" />
      <path d="M4 11.5l1.5 1.5l2.5 -2.5" />
      <path d="M4 17.5l1.5 1.5l2.5 -2.5" />
      <line x1="11" y1="6" x2="20" y2="6" />
      <line x1="11" y1="12" x2="20" y2="12" />
      <line x1="11" y1="18" x2="20" y2="18" />
    </Svg>
  )
}

function TiStar({ size, color }) {
  return (
    <Svg size={size} color={color}>
      <path d="M12 4l2.4 4.9l5.4 .8l-3.9 3.8l.9 5.4l-4.8 -2.5l-4.8 2.5l.9 -5.4l-3.9 -3.8l5.4 -.8z" />
    </Svg>
  )
}

function TiChevronDown({ size, color }) {
  return (
    <Svg size={size} color={color}>
      <path d="M6 9l6 6l6 -6" />
    </Svg>
  )
}

function TiCheck({ size, color }) {
  return (
    <Svg size={size} color={color}>
      <path d="M5 12l5 5l9 -9" />
    </Svg>
  )
}
