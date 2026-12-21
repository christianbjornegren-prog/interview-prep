# Intervjucoach – Projektöversikt

## Syfte
AI-driven intervjuträningsapp för konsulter. Träna inför specifika 
uppdrag baserat på din egen kompetensbank.

## Designprincip
Coach not judge: appen är en förberedelsepartner, inte ett bedömningssystem.
All copy ska inta konsultens perspektiv – fokus på strategi och förberedelse,
aldrig på brister. Perspektivet är alltid "jag är på din sida och hjälper dig
gå in i rummet förberedd".
Namnkonventioner: "Förbered dig på" (ej "gap"), "Prioritera dessa" (ej "kritiska
gap"), "Dina styrkor" (ej "täckta krav"), "träningsindikator" (ej "betyg").
Färgspråk: EN ENDA uppmärksamhetsfärg – amber (var(--color-feedback-warning)) reserveras
för "Prioritera dessa". "Förbered dig på" är NEUTRALT (inga varningstrianglar/röd/amber).
Styrkor = grön (var(--color-feedback-success)), täckning = var(--color-accent-purple).
Färger ALDRIG som hex – alltid Boulder-tokens (se Designsystem nedan).

## Tech Stack
- React + Vite, HashRouter, Tailwind CSS
- Firebase (Firestore + Auth + Storage), Blaze-plan
- Claude API (kompetensextraktion, jobbanalys, kravmall, feedback) – modell `claude-sonnet-5-5`,
  se "Claude-modell och anrop"
- OpenAI Whisper (STT) + röst via OpenAI Realtime (gpt-realtime-2.1-mini) via Vercel-proxy
- GitHub Pages via GitHub Actions CI/CD, på egen domän https://intervjucoach.boulder.se
  (sedan 2026-12-04; CNAME i boulder.se:s Azure DNS → christianbjornegren-prog.github.io,
  satt av Boulders IT). Vite `base: '/'`. Gamla github.io/interview-prep/ skickas vidare hit.
  Byts domänen igen måste base och domänen i GitHub Settings → Pages ändras SAMTIDIGT,
  annars blir sidan tom (skriptfilerna hamnar på fel sökväg). Nya domäner måste även
  läggas till i Firebase → Authentication → Authorized domains (annars nekas inloggningen).
- Lokal dev: localhost:5173

## Arkitektur
- Vercel är appens proxy för ALLA nyckelbärande anrop: api/claude.js (Claude), api/whisper.js,
  api/tts.js (OpenAI). Nycklarna (ANTHROPIC_API_KEY, OPENAI_API_KEY) finns BARA i Vercel.
  Se "Säkerhet: nycklar och proxy".
- Firebase hanterar all data och auth
- WebRTC-versionen är övergiven – använd ENBART TTS-versionen (InterviewSimulatorTTS.jsx).
  Routen /intervju/:jobId pekar numera på InterviewSimulatorTTS (gamla WebRTC-komponenten
  borttagen); /intervju-tts/:jobId är den kanoniska routen.

## Datamodell
users/{uid}/cvs/{cvId} → { label, fileName, source:'upload'|'legacy', competencies:[...], competencyCount, createdAt }
  → Ett CV bär SINA EGNA kompetenser (inbäddad array, ≤ ~25 st). Ingen samlad bank.
users/{uid}/competencies/{docId}  → ÄLDRE (före CV-modellen). Läses ENBART av migreringen
  (migrateLegacyCompetencies) som kopierar dem till cvs och MÄRKER originalen med
  `migratedToCvId` – de RADERAS INTE (rollback-säkert: gamla appversionen ser samma bank).
  Märkta originaler ignoreras av den nya appen. Städning = separat, senare beslut.
users/{uid}/jobs/{jobId}
  → cvId (string|null) + cvLabel = UPPDRAGET STYR: exakt ETT CV per uppdrag, ett CV kan ha
    flera uppdrag. Saknat/null cvId = inget CV kopplat (äldre uppdrag) → träning SPÄRRAD.
  → bl.a. jobTitle, company, summary, rawJobText, questions[], questionsEn[],
    requirements [{ requirement, importance:'hög'|'medel'|'låg', match:'stark'|'delvis'|'svag', note, howToAddress }],
    quickFacts { kund, roll, miljö, fokus } och sections [{ heading, points[] }]
    (äldre jobb har gapAnalysis {covered,gaps} ELLER {criticalGaps,...} istället för
     requirements; resolveRequirements() mappar dem framåt → vyn kraschar aldrig)
  → kravspec (object|null) = uppdragets KRAVMALL, se "Kravmall och teknisk intervju":
    { fileName, title, createdAt, requirements:[{ id:'k1', requirement,
      kind:'obligatoriskt'|'meriterande', points:number|null,
      fulfilled:'ja'|'nej'|'ej angivet', response }], personalTraits[] }.
    Saknat/null = ingen kravmall (alla äldre uppdrag) – allt fungerar som förut.
    requirements[] kan då bära `ref` ('k3') som pekar på kravmallens rad.
  → questionsTech[] / questionsTechEn[] = TEKNISKA frågor utifrån kravmallen
    [{ id, question, category:'kompetens', rationale, ref, requirement, kind, points }].
    Svenska skapas när kravmallen läggs till; engelska LAT. Nollställs vid CV-byte
    (skapas om lat) och när kravmallen tas bort.
  → questions[] är ALLTID svenska (skapas av analyzeJobPosting vid uppdragsskapandet).
    questionsEn[] skapas LAT – först när någon väljer engelska – av
    generateInterviewQuestions() och sparas bredvid. De svenska rörs aldrig,
    så äldre uppdrag är oförändrade och ingen migrering behövs.
users/{uid}/jobs/{jobId}/feedback/{feedbackId}
  → inkluderar sharedWithSeller (boolean, default false) + sharedAt (timestamp|null)
    Saknat sharedWithSeller behandlas överallt som false.
  → cvId + cvLabel = vilket CV sessionen bedömdes mot (snapshot, överlever CV-byte).
  → language ('sv'|'en') = språket intervjun hölls på. Saknat fält behandlas
    överallt som 'sv'. Styr EN-märkningen i Historik och säljarens delade vy.
  → track ('allmän'|'teknisk') = intervjutyp. Saknat fält = 'allmän'. Styr märkningen
    "Teknisk" i Historik och säljarens delade vy.
  → expiresAt (timestamp) = raderingsdatum, 30 dagar efter träningen. Firestores TTL-policy
    raderar dokumentet automatiskt. INGEN `transcript` (utskriften av svaren sparas inte).
    Se "Integritet och lagringstid".
pendingProfiles/{email} → { name, email, createdAt, cvs: [{ id, label, fileName, competencies, ... }], jobs: [{ id, cvId, ... }] }
  → cvs[].id genereras klientsidigt (generateCvId) och BEHÅLLS som dokument-id vid
    överlämningen, så jobs[].cvId fortsätter peka rätt. Äldre profiler med `competencies[]`
    konverteras till cvs (convertLegacyPendingCompetencies) – vid visning OCH vid överlämning.
systemEvents/{eventId} → { type, severity: 'info'|'error', step, message, uid, createdAt, context? }
  → TEKNISK driftlogg (Whisper→Claude→TTS→Firestore). ALDRIG betyg/feedbackinnehåll.
    Oföränderlig: write-only för inloggad (egen uid), läs endast admin.
  → type: pipeline_error | client_error (fel) samt session_started | session_completed |
    session_aborted | audio_blocked | tts_retry (info). step: whisper | claude | tts | firestore | complete |
    mic | recorder | start | app | pending_migration.
  → context = FELSÖKNINGSUNDERLAG (sedan 2026-11): enhet/webbläsare, appversion, sessions-id,
    läge i intervjun, HTTP-status, inspelningsformat, förloppet fram till felet (trail).
    VITLISTA (CONTEXT_FIELDS i lib/diagnostics.js) – allt annat kastas i sanitizeContext().
    Äldre händelser saknar fältet; allt som läser det måste tåla null.

## Integritet och lagringstid (2026-11-18)
Bakgrund: en konsult frågade om ljudfilerna sparas. Svaret ska vara nej, och det ska gälla i praktiken.
- LJUD: sparas aldrig. Finns i webbläsarens minne, går via api/whisper.js (loggar bara storlek)
  till OpenAI /v1/audio/transcriptions (ingen lagring enligt OpenAIs datatabell, ingen träning).
  Firebase Storage används inte.
- SVAREN (text): skickas till Claude för feedbacken och sparas INTE. Tidigare sparades
  `transcript` på feedback-dokumentet utan att visas någonstans – borttaget. Anthropic raderar
  API-data inom 30 dagar och tränar inte på den.
- FEEDBACK: raderas 30 dagar efter träningen (`lib/retention.js`, FEEDBACK_RETENTION_DAYS).
  - Simulatorn sätter `expiresAt`. TTL-policyn ligger i `firestore.indexes.json` (fieldOverrides,
    collectionGroup feedback, `ttl: true`) och deployas med `firebase deploy --only firestore:indexes`.
    TTL raderar normalt inom ett dygn efter utgångsdatumet.
  - firestore.rules TVINGAR det: create kräver expiresAt ≤ nu + 31 d och nekar `transcript`;
    update får bara röra sharedWithSeller/sharedAt (raderingsdatumet kan inte flyttas).
  - Befintliga sessioner: `scripts/retention-backfill.mjs` (torrkörning, `--apply` ändrar) räknar
    30 dagar från TRÄNINGEN: äldre raderas, yngre får expiresAt = createdAt + 30 d, transcript tas
    bort. Kördes mot produktion 2026-11-27: 36 transcript borttagna, 25 sessioner raderade, 14 kvar.
    Kräver Google-inloggning (`gcloud auth application-default login`, gcloud installerat via brew)
    – Firebase CLI:ts inloggning räcker inte.
  - Även delad feedback försvinner för säljaren efter 30 dagar. Medvetet val av ägaren.
- TEXT: konfigurationsskärmen (före start), FeedbackPage (raderingsdatum, sv+en via
  feedbackCopy.retentionNote) och Om-sidan ("Din data"). Håll dem sanna om något ändras.
- CV och uppdrag har ingen automatisk radering (rensas under Inställningar). Kravmallens
  krav och svar ligger på uppdraget och följer det; originalfilen sparas aldrig.

## Viktiga beslut
- CV PER UPPDRAG (ersätter den kumulativa kompetensbanken, 2026-11-06): varje uppladdning blir
  ett eget CV. Uppdraget pekar ut vilket CV som gäller (cvId). Analys (analyzeJobPosting),
  engelska frågor och feedback bygger ENBART på det kopplade CV:ts kompetenser – aldrig på
  alla. Både konsulten och säljaren kan koppla/byta CV. Utan kopplat CV kan träning INTE starta.
- Feedback sparas med historik per jobbannons
- Jobbannonser sorteras på senaste aktivitet, arkivering som opt-in
- Betygsskala: 1–10 (overallScore + questionFeedback.score). Kalibreras i claude.js
  (POÄNGSKALA 1–10). All display ska visa "/10" – aldrig "/5".
  Färgtrösklar för betyg (gäller ALLA betygsdisplayer – FeedbackPage, JobPage Historik,
  KonsultProfilPage Delad feedback): ≥8 --color-feedback-success, ≥6 --color-feedback-warning,
  <6 --color-feedback-error. Genomskinliga bakgrunder via color-mix(in srgb, var(…) 12%, transparent)
  – hex+alfa-suffix ('#22c55e20') fungerar inte med var().
  OBS: detta är betygströsklar (1–10), ej att förväxla med JobCard/gap-analysens
  scoreRatio (0–1 matchningsandel: ≥0.7 grön, ≥0.4 gul).
- Förtroende-i-arkitektur: konsulten äger sin träning. Feedback är PRIVAT by
  default och delas med säljaren ENBART via konsultens opt-in (sharedWithSeller),
  återkalleligt när som helst. Driften loggas tekniskt (systemEvents) utan betyg.

## Miljövariabler (.env.local)
VITE_FIREBASE_PROJECT_ID=interview-prep-81cb6 (INTE .firebaseapp.com)
VITE_FIREBASE_STORAGE_BUCKET=interview-prep-81cb6.appspot.com
ANTHROPIC_API_KEY=<TESTnyckel> – används BARA av end-to-end-testerna. Utan VITE_-prefix,
  så den kan aldrig byggas in i appen. Lägg ALDRIG en nyckel i en VITE_-variabel.

## Säkerhet: nycklar och proxy (2026-12-07)
Bakgrund: Claude-nyckeln (VITE_CLAUDE_API_KEY) byggdes in i appens JavaScript och kunde läsas
av vem som helst. Den användes av någon utomstående (Fable 5.2 via en kodagent, 4 och 6 dec,
~$18) tills organisationens utgiftsgräns ($25) stoppade allt – även appen. Proxyfunktionerna
svarade dessutom vem som helst (CORS *, ingen inloggning).
- `api/_auth.js` (understreck = ingen egen funktion i Vercel): `guard()` kräver Firebase-ID-token
  (`Authorization: Bearer`), kontrollerad mot Googles publika nycklar med `jose` – ingen
  servernyckel till Firebase behövs. Kontot måste vara boulder.se eller admin-listan (samma
  regel som AuthGate). CORS bara för https://intervjucoach.boulder.se och localhost.
  Byts domänen måste `isAllowedOrigin` ändras SAMTIDIGT.
- `api/_claude-core.js`: `buildAnthropicRequest()` – SERVERN väljer modell (`MODEL`), sätter
  fallbacks och tak på max_tokens, släpper bara igenom appens fält. Nästa modellbyte görs HÄR.
- `api/claude.js`: proxyn. Loggar bara status/tid/uid – aldrig innehåll. `vercel.json` ger den
  maxDuration 300 s (uppdragsanalysen tar upp till ~160 s). Vercels tak för anropets storlek
  är 4,5 MB → mycket stora PDF:er ger 413 (begripligt fel i appen).
- Webbläsaren: `src/lib/proxy.js` (`PROXY_URLS`, `authHeader()`). `claude.js` skickar via proxyn;
  `setClaudeTransport()` låter E2E-testerna anropa Anthropic direkt med testnyckel och SAMMA
  `buildAnthropicRequest` (test/integration/claudeDirect.js).
- `api/getRealtimeToken.js` (WebRTC-resten, öppen) är borttagen. VITE_METERED_* och
  VITE_CLAUDE_API_KEY är borttagna ur deploy.yml.
- `proxyAuth.test.js` bevisar grinden, fältfiltret och att ingen appfil eller deploy.yml
  innehåller en Claude-nyckel eller ett direktanrop till Anthropic.
- Anthropic-kontot: en arbetsyta per app med egen nyckel och egen månadsgräns, så att en app
  (eller tester) aldrig kan stoppa en annan.

## Designsystem (Boulder designsystem, ansiktslyft 2026-11)
Källa: designerns Figma-export, inlagd ORÖRD – ny export = byt filerna:
- `src/styles/tokens.css` (alla tokens som CSS-variabler, laddas först i main.jsx)
- `tailwind.boulder.js` (designerns Tailwind-config). `tailwind.config.js` slår ihop den
  med appen: designerns `screens` (tablet/desktop/wide) LÄGGS TILL – de ersätter INTE
  sm/md/lg, som appen använder. `brand.*` finns kvar för bakåtkompat.
- `design-system/BOULDER-DESIGNSYSTEM.md` (regler), `tokens.json`,
  `design-system/FACELIFT-MAPPING.md` (översättning gamla hex → tokens, per roll).
Regler i korthet:
- LJUST tema: `<html data-theme="light">` i index.html. Sidomenyn är alltid mörk
  (`data-theme="dark"` på den). Byt temat på EN rad om det ska bli mörkt igen.
- ALDRIG hex i komponenter – bara tokens: inline `'var(--color-…)'`, klasser som
  `text-text-primary`, `bg-background-primary`, `border-border-default`,
  `bg-action-primary-background`, `text-link-text`, `text-feedback-error`.
  Undantag: Googles logofärger, modaldimning rgba(0,0,0,…).
- Vit text bara PÅ fyllda ytor (`--color-action-primary-text`, `--color-tag-text`);
  annars blir den osynlig i ljust tema.
- Lila = interaktion (knappar, länkar, aktiv flik, fokus). Data-lila (kravtäckning,
  progress, icke-klickbara etiketter) = `--color-accent-purple`. Blå = bara info.
- Font: Poppins (rubriker vikt 500), Syne 700 för display-stilar.
- Kategorifärger i kompetenslistan = taggpaletten (`--color-tag-*`), vit taggtext.
- Intervjuringen: CONNECTING border-strong, AI_SPEAKING feedback-info, WAITING
  feedback-success, RECORDING feedback-error, PROCESSING text-secondary, FINISHED tag-teal-1.
- Ingen glöd (PRIMARY_GLOW = 'none' i lib/theme.js).
- `scripts/check-facelift.mjs [bas-ref]` bevisar att en ändring BARA rör utseende
  (AST-jämförelse utan className/style/färgvärden). Använd vid framtida stiländringar.

## UI-konventioner
- Kompetensbanken visar kompetenser grupperade per kategori i accordion (alla kollapsade by default)
- Filter-chips i kompetensbanken behålls och styr vilka kategorier som syns
- JobPage har ENBART två tabbar: "Förberedelse" och "Historik" (Intervjufrågor-tabben är borttagen)
- JobPage: om role == 'saljare' döljs Historik-tabben och Starta-knappen; Förberedelse visas alltid
- JobPage läser targetUid från location.state – används för Firestore-anrop (säljare tittar på konsults jobb)
- JobPage = executive briefing-layout (desktop-first). Bryter ut ur appens smala max-w-5xl till
  ~1200px centrerat via `relative left-1/2 -translate-x-1/2 w-[min(1200px,100vw-2rem)]`
  (gäller ENBART uppdragsvyn; Layout/övriga vyer orörda). Stackar till en kolumn under lg.
- JobPage header: titel + kund till vänster, "🎙 Starta intervjuträning" (brand-purple) till höger
  på samma rad. Flikar under headern.
  - Header-knappen och sidans back-länk DÖLJS i konfigurationsläget (`inConfig`).
    Konfigurationsskärmen har en egen back-länk och en egen startknapp – utan
    spärren visas två startknappar och två back-länkar samtidigt.

### Visuell hierarki – primär åtgärd
- `components/StartInterviewButton.jsx` är appens ENDA primära CTA. Används på
  Home (primär + ReadyToTrainCard), JobPage (header + Historik-tomtillstånd) och
  konfigurationsskärmen (`fullWidth`, med `loading`/`loadingLabel` för
  frågegenereringen). Fanns tidigare i fyra varianter med olika storlek och
  blandat emoji/pil – appens viktigaste knapp såg olika ut beroende på var man stod.
- `lib/theme.js` håller `PRIMARY_GLOW` / `PRIMARY_GLOW_HOVER` och brand-färgerna,
  så uttrycket inte glider isär mellan sidorna.
- REGEL: bara EN fylld knapp per vy. Tydlighet kommer från kontrast och
  isolering – INTE från storlek. Knappen är medvetet återhållen (px-5 py-3,
  text-sm); ett tidigare försök att förstora den (px-6 py-3.5, text-base) gjorde
  den bara trubbig.
- Sekundära åtgärder är nedtonade till KONTUR: "+ Lägg till nytt uppdrag" på Home
  (transparent bakgrund, #404040 border, grå text). Den delade tidigare exakt
  samma fyllda lila yta som den primära åtgärden – då framhävdes ingen av dem.

### Ikonspråk
- Streckade SVG:er som ärver `currentColor` (`stroke-width: 2`, 16px i knappar).
  Samma språk som JobPage-vyns Ti*-ikoner.
- INGA emoji och inga dekorativa pilar i KNAPPETIKETTER. Emoji renderas olika per
  plattform, sitter på fel baslinje och har egen färg som bryter designen.
  Gäller även inspelningsknappen i intervjun – dess läge bärs av färg, puls och text.
- Regeln gäller knappar, INTE inline-textlänkar. Pil på en textlänk
  ("Ladda upp →" i Home:s tomma-bank-banner) är en vedertagen navigationssignal
  och ska vara kvar. Samma sak för pilar som bär BETYDELSE, t.ex. DriftPage:s
  "Whisper → Claude → TTS".
- Förberedelse-tab = FULLBREDD, ingen högerräls. Uppifrån och ned:
  1. AI-summering (job.summary) + "🔄 Uppdatera analys" (höger)
  2. Quick facts som rad av pills (Kund/Roll/Miljö/Fokus, från resolveQuickFacts)
  3. Metric-rad (4 kort, deriveGapBuckets): Kravtäckning %, Att prioritera, Att förbereda, Dina styrkor.
     Kravtäckning-kortet innehåller progressbaren OCH "X av Y krav starkt matchade" (ingen lös rad under).
     Övriga kort har m-sub som förklarar talet. Korten är KLICKBARA wayfinding (role=button, tabindex,
     Enter/Space, fokusring, ti-chevron-down) → smooth-scroll till sektionens id-ankare + .section-flash.
  4. "Prioritera dessa" (amber) – 2-kolumnsgrid; per kort: krav, metarad (Krav/Din matchning), howToAddress
     prominent. 0 prioritera → positivt tomtillstånd ("Stark matchning – inget kritiskt att prioritera").
  5. "Förbered dig på" – NEUTRAL 2-kolumnslista med "Delvis"-märkning (inga varningstrianglar).
  6. "Dina styrkor" – chip-moln fullbredd, ALLTID synligt.
  7. "Hela uppdragsbeskrivningen" längst ned: job.sections strukturerat, annars parseJobDescription(rawText)
     (prefix-strippad, BEVARAR radbrytningar, detekterar rubriker/punkter).
  Wayfinding-färger (ikonbricka ljus bg + mörk ikon, samma ikon på rubriken): Kravtäckning lila ti-chart-pie,
  Att prioritera amber ti-flag, Att förbereda neutral ti-list-check, Dina styrkor grön ti-star.
- Back-knapp i JobPage: om targetUid → /konsulter/:uid, annars → /
- Intervjuflödet: JobPage → konfigurationsskärm (ersätter tab-innehållet) → InterviewSimulatorTTS
- Konfigurationsskärm: tvåkolumns layout — vänster: inställningar, höger: live-preview av frågor
- Konfiguration skickas som location.state: { numQuestions, focus, difficulty, selectedQuestions }
- selectedQuestions är den förberäknade listan — simulatorn använder den direkt

### Intervjuaffordans (InterviewSimulatorTTS)
- Tillståndsstyrd copy bärs av BÅDE ring-färg OCH text (a11y):
  - AI_SPEAKING: subLabel "{Namn} frågar...", ingen knapp
  - WAITING_FOR_USER: subLabel "Din tur — tryck på knappen när du är redo", grön
    puls-knapp "🎙 Tryck för att svara" (waitingPulse-animation), intro-hint visas
  - RECORDING: knapp "⏹ M:SS — tryck när du är klar" (live-timer), röd
  - PROCESSING: subLabel "Analyserar ditt svar...", pulsande text, ingen knapp
- Inspelnings-timer: `recordingSeconds`-state + setInterval i useEffect, formateras
  via `formatRecordingTime(s)` från lib/interviewPhase.js
- Engångs-introhint (dismissbar): visas när `WAITING_FOR_USER && currentQuestionIndex === 0`
  och `users/{uid}.hasSeenInterviewIntro !== true`. Vid dismiss: updateDoc → hasSeenInterviewIntro:true.
  Ton: lugn, ingen press. Hämtas via getDoc på mount.
- Ren logik i `src/lib/interviewPhase.js` (exporterad, enhetstestad):
  - `PHASE_STATES` – kanoniska state-strängar (ersätter lokal STATES-konstant i simulatorn)
  - `buttonStateForPhase(phase, { interviewerName })` → `{ label, subLabel, enabled, recording, showSpinner }`
  - `shouldShowIntroHint(hasSeenInterviewIntro)` → boolean
  - `formatRecordingTime(totalSeconds)` → "M:SS"
- Testtäckning: `test/unit/interviewPhase.test.js` – 50 tester täcker alla 7 states,
  fallback för okänt state, intro-hint-logik, timer-formatering

### Ljud och inspelning i Safari/iPhone (2026-11)
Rotorsak till de vanligaste felen i Driftöversikten ("The request is not allowed by the user
agent…"): WebKit – ALLA webbläsare på iPhone/iPad och Safari på Mac – nekar `audio.play()`
som inte startas av ett tryck. Simulatorn auto-startar och hämtar rösten över nätet först, så
när ljudet väl skulle spelas fanns inget tryck kvar.
- `lib/audioUnlock.js`: ETT delat `<audio>`-element (`getSharedAudio()`) för alla repliker.
  Spärren sitter per element och släpper när elementet en gång startats i ett tryck.
  `unlockAudio()` spelar en tyst WAV på elementet och MÅSTE anropas SYNKRONT i klicket, före
  första `await` – görs i JobPage `launchInterview()`. Skapa ALDRIG `new Audio()` per replik.
- Skyddsnät: nekas uppspelningen ändå (direktlänk, omladdad sida) visar simulatorn knappen
  "Tryck för att starta ljudet" (`needsTap`) och loggar `audio_blocked` som INFO – inte fel.
- `startPlayback()` anropar `play()` direkt. Vänta INTE på `canplaythrough` – på iPhone kommer
  den inte alltid förrän uppspelningen redan begärts.
- `lib/recording.js` (ren): `pickRecordingMimeType()` väljer WebM (Chrome/Edge/Firefox, nyare
  Safari) eller MP4 (äldre Safari, som kastar om man begär WebM). `baseMimeType()` följer med
  som Content-Type till `api/whisper.js`, där `resolveAudioFormat()` namnger filen efter
  formatet (OpenAI avgör format på filändelsen). Okänt/saknat → webm, som förut.
  `recorder.start(100)` bara för WebM; MP4 spelas in i ett stycke.
- Mikrofonfel → `micErrorCopyKey()` → begriplig text (micDenied/micUnavailable/micUnsupported)
  och loggas med step 'mic'. Avbrutna hämtningar (användaren lämnade) loggas ALDRIG som fel –
  de blir `session_aborted`.
- Användaren ser aldrig råa tekniska fel i intervjun ("Whisper HTTP 400"): `copy.answerFailed`,
  `copy.noSpeech`, `copy.speechFailed`, `copy.startFailed` (+ "Försök igen"). Det tekniska
  loggas i systemEvents.
- Screen Wake Lock hålls under intervjun (tas om vid `visibilitychange`) så telefonen inte
  släcker skärmen mitt i ett svar.
- OVERIFIERAT PÅ RIKTIG IPHONE tills det körts i produktion (lokalt går inte: mikrofonen
  kräver HTTPS och Google-inloggningen en godkänd domän). Safari på Mac mot localhost täcker
  WebKit-reglerna. Se docs/SMOKE_TEST_MOBILE.md.

### Mobilanpassning (2026-11)
Inte en mobilapp – samma sidor ska gå att använda i telefonen. Desktop (≥1024 px) är orört.
- Allt mobilspecifikt är `max-sm:` (under 640 px) eller `max-desktop:` (under 1024 px), så
  det kan inte påverka desktop. Ingen sidledes rullning vid 360 px.
- `src/index.css`: under 640 px får alla fält 16 px text (annars zoomar iOS in sidan vid
  fokus och zoomar inte ut igen) och 44 px minhöjd. Hjälpklassen `.tap-target` ger
  textknappar/länkar 44 px träffyta utan att ändra utseendet på större skärmar.
- Tryckytor ≥ 44 px. Primärknappen (StartInterviewButton) är fullbredd på mobil.
- Modaler: maxhöjd + intern rullning. JobCvPicker radbryter (var orsaken till sidledes rullning).
- Kända kvarstående: Användarhanteringens tabell rullar i sidled inuti sin ram (kort-vy kräver
  ny struktur); delningsreglaget på feedbacksidan är 48×28 visuellt.

### Dashboard onboarding (Home.jsx, inloggad konsult)
- Ren logik i lib/onboarding.js (enhetstestad): computeChecklist(), resolvePrimaryCta(),
  resolveEmptyState(). Inga Firestore-anrop i hjälparna.
- Primär CTA "🎙 Starta intervjuträning" (brand-purple) högst upp:
  - 0 aktiva uppdrag → knappen visas inte (tomma-state-kortet tar över)
  - exakt 1 uppdrag → navigerar direkt till /jobb/:jobId (Förberedelse-tabben)
  - flera uppdrag → öppnar JobPickerModal (välj uppdrag att träna på)
- Vägledande tomma states (resolveEmptyState):
  - 'no-jobs': kort "Lägg till ditt första uppdrag…" + knapp → /jobb/ny
  - 'no-training': kort "Du är redo – starta din första träning" + Starta-knapp, ovanför listan
  - 'normal': primär CTA + uppdragslista. 'no-training' undertrycks tills feedback laddats
    (loadingFeedbacks) för att undvika flimmer.
- Onboarding-checklista ersätter gamla profileActivated-bannern: tre steg (CV uppladdat /
  Uppdrag tillagt / Första träning) med avbockning. Visas medan profileActivated && !allDone;
  döljs automatiskt när alla tre är klara, eller manuellt via ✕ (clearProfileActivated).
- FileUpload success-state: ersätter uppladdningsformuläret med "✓ {antal} kompetenser
  tillagda!" + nästa-steg-länk till /jobb/ny (ENDAST när !targetUid, dvs konsultens egen
  upload — döljs för säljare). Diskret "Ladda upp ett till CV" återställer formuläret.
- recharts är INTE installerat (övervägt för dashboard-grafik, ej infört).

## Intervjukonfiguration (standardvärden)
- Antal frågor: 5 (alternativ: 3, 5, 8)
- Fokus: Mix (alternativ: Erfarenhet, Kompetens, Situation, Teknisk). "Teknisk" = tekniskt
  inriktade frågor utifrån uppdragets KRAVMALL; kräver att uppdraget har en kravmall, annars är
  valet synligt men låst med förklaring. Övriga fokus är oförändrade.
- Svårighetsgrad: Standard (alternativ: Avslappnad, Standard, Hård)
- Språk: Svenska (alternativ: Svenska, English) – per SESSION, inte per uppdrag

## Claude-modell och anrop (claude.js, 2026-12-04)
- `claude-sonnet-4-5` STÄNGDES av Anthropic 2026-11-30 – alla anrop gav 404 (CV-tolkning,
  uppdragsanalys, engelska frågor, feedback). Upptäcktes 2026-12-04 via en säljare; syntes INTE
  i Driftöversikten eftersom Claude-fel utanför intervjun inte loggas där. Efterträdaren i
  samma klass är `claude-sonnet-5-5` (billigare per token, snabbare: uppdragsanalys ~20–30 s).
- ALLA anrop går genom `callClaude()` (text/JSON) eller `callClaudeTool()` (strukturerad data),
  som skickar via proxyn api/claude.js (modellen sätts i api/_claude-core.js).
  Lägg aldrig till ett eget `fetch` mot Claude – då missas det som samlats där:
  - Modellen tänker ALLTID innan den svarar och tänkandet räknas in i `max_tokens`. Den räknar
    dessutom ~30 % fler tokens för samma text. Därför höga tak (8000–16000) och uttalad
    ansträngning: `EFFORT.extract`/`write` = low, `EFFORT.judge` (kravmatchning, feedback) = medium.
  - Ett verktyg kan inte TVINGAS (`tool_choice: tool/any` ger 400). `callClaudeTool` ber om
    anropet, kontrollerar att det kom och försöker en gång till.
  - Modellen kan avböja (`stop_reason: 'refusal'`). `fallbacks: 'default'` + beta-rubriken
    `server-side-fallback-2026-07-01` låter Anthropic köra om på en reservmodell i samma anrop;
    annars visas ett begripligt fel. Rubriken är CORS-godkänd (verifierat).
  - Läs svarsblock på `type`, aldrig på plats – första blocket kan vara ett tänkande-block.
- Kravmatchningen blev STRÄNGARE med den nya modellen (Android-CV mot Android-uppdrag: 6 av 9
  starka, tidigare 11 av 12; projektledar-CV: 1). Betygsskalan är kalibrerad i prompten men kan
  ha förskjutits. `npm run test:e2e` är regressionstestet.
- Nästa modellbyte: bevaka Anthropics avvecklingslista
  (platform.claude.com/docs/en/about-claude/model-deprecations) i god tid.

## Kravmall och teknisk intervju (2026-12-04)
Bakgrund: annonsen beskriver uppdraget i löptext. KRAVMALLEN är den formella listan anbudet
utvärderas mot – obligatoriska krav (ja/nej) och mervärdeskrav (poäng) – oftast ifylld av
säljaren med hur konsulten uppfyller varje krav. Träffar konsulten en tekniker är det den som
gås igenom, krav för krav ("verifierar kravuppfyllnad"). En chef/team lead ställer i stället
de övergripande frågor appen redan har.
- ÄGARENS BESLUT 2026-12-04 (efter första lokala testet):
  - Ingen egen inställning "Intervjutyp" – tekniskt spår är valet "Teknisk" under FOKUS
    (`TECH_FOCUS`, `trackForFocus`). På sessionen sparas fortfarande `track`.
  - Tekniska frågor ska ligga på SAMMA NIVÅ som de vanliga: öppna, 1–2 meningar, tekniskt
    orienterade. Första versionen (implementationsdetaljer, felsökningsscenarier) var
    "alldeles för detaljerad". Höj `TECH_QUESTIONS_VERSION` när prompten ändras – sparade
    frågor av äldre version skapas då om (`currentTechQuestions`).
  - POÄNG VISAS ALDRIG i gränssnittet. De sparas på kravet och används bara i prompterna för
    att prioritera. Ingen förklaringstext ("Krav: …") under frågorna i förhandsvisningen.
- `lib/kravspec.js` (REN, enhetstestad): datakontraktet (KRAV_KINDS, TRACKS – svenska värden,
  översätts aldrig), `normalizeKravspec` (stabila id:n k1…, säkra standardvärden, bara kända
  fält), `kravspecForPrompt`, `normalizeTechQuestions` (KODEN sätter category och kopplar frågan
  till sitt krav – modellen litas inte på), `attachKravspecToJob`, `buildKravspecRemoval`.
- `lib/xlsxText.js`: läser .xlsx/.xlsm till text i webbläsaren (jszip + egen XML-läsning,
  ingen formatering). Excel är huvudformatet: en PDF-export KLIPPER långa celler och delar
  tabellen över sidor (verifierat mot en riktig mall: krav upp till 587 tecken i Excel, 203 i
  PDF). PDF skickas som dokument till Claude, Word läses med mammoth. `.xls` nekas med
  instruktion att spara om.
- claude.js: `extractRequirementSpec(file)` (kravmall → struktur; ifyllnadsinstruktioner
  rensas bort, ALDRIG e-post/telefon/pris), `generateTechnicalQuestions()` (10–12 frågor, ett
  krav per fråga, viktigast först, samma nivå som vanliga intervjufrågor, skrivna för att LÄSAS UPP),
  `buildJobAnalysisSystemPrompt({ hasKravspec })` – utan kravmall är prompten ORDAGRANT den
  gamla (låst av test). Med kravmall: requirements utgår från kravmallens krav (med `ref`),
  och match bedöms ÄRLIGT mot CV:t – INTE mot svaret i kravmallen (som alltid säger Ja).
  `buildFeedbackConfigNote({ track })`: teknisk intervju bedöms på konkret, egen teknisk
  erfarenhet av kravet; frågorna skickas med sitt `requirement`.
- ORIGINALFILEN SPARAS ALDRIG. Bara kraven och svaren hamnar på uppdraget.
- Flöden (kravmallen är alltid valfri):
  - Nytt uppdrag (`createJobFromPosting({ specFile, extractSpec, generateTech })`): kravmallen
    tolkas PARALLELLT med CV:t och de tekniska frågorna skapas parallellt med analysen → nästan
    ingen extra väntan. Oläslig kravmall AVBRYTER (uppdraget sparas inte utan den); misslyckade
    tekniska frågor gör det inte (skapas lat). Fas 'spec' i stegvisningen.
  - Befintligt uppdrag: `JobKravspecCard` på uppdragssidan (under CV-raden; konsult OCH säljare,
    även väntande profiler via store.saveJob) – ladda upp / byt / ta bort. Med kopplat CV görs
    kravanalysen om och tekniska frågor skapas; de vanliga frågorna rörs INTE. Allt i EN skrivning.
  - Koppla/byta CV: `linkCvToJob` skickar med kravmallen; tekniska frågor nollställs.
  - "Uppdatera analys" skickar med kravmallen.
- UI: Förberedelse märker krav med "Kravmall: Obligatoriskt / Mervärde" och har sektionen
  "Kravmallen" (utfällbar, neutral) med svaret som angetts för varje krav – konsulten har ofta
  inte fyllt i mallen själv och ska kunna stå för den. Konfigurationen: Fokus "Teknisk"; frågorna
  i förhandsvisningen ser ut som de vanliga (etikett "Teknisk"). Historik/delad feedback:
  märkningen "Teknisk".
- Uppdrag utan kravmall är oförändrade: samma anrop, samma prompt, samma dokument (kravspecFlow.test.js).
- Ej gjort (medvetet): tekniskt spår utan kravmall, följdfrågor på svaret, annons som fil.

## Intervjuspråk (svenska/engelska)

### KÄRNPRINCIP – datakontraktet är svenskt
Språkvalet styr PROSA och TAL. Det styr ALDRIG datavärden.
`match` (stark/delvis/svag), `importance` (hög/medel/låg), `strength`
(Hög/Medel/Låg), frågornas `category` (erfarenhet/kompetens/situation/motivation)
och CATEGORY_ENUM är NYCKLAR som koden jämför med `===` – de översätts aldrig,
oavsett intervjuspråk. Det är den principen som gör att gapAnalysis,
kompetensbanken och filtren är helt orörda av språkstödet.

### Moduler
- `lib/language.js` – enda sanningskällan. `normalizeLanguage()` faller ALLTID
  tillbaka på 'sv' (tål null, regionkoder, versaler, skräp). `isEnglish()`,
  `LANGUAGE_LABEL`, `SUPPORTED_LANGUAGES`.
- `lib/interviewScript.js` – intervjuarens repliker (`buildGreeting`,
  `buildBridge`, `buildClosing`), röst-/namnval (`pickVoiceAndName(language, rng)`
  – rng injicerbar för test) och intervjuskärmens text (`screenCopy`).
  `capForSpeech()` skyddar mot TTS-takets 4096 tecken.
  De svenska replikerna är ORDAGRANT oförändrade och låsta av tester.
- `lib/interviewPhase.js` – `buttonStateForPhase(phase, { interviewerName, language })`
  och `buildRecordingLabel(seconds, language)`. Utan `language` = svenska.

### Vad som byter språk
Intervjufrågorna, intervjuarens repliker och namn, HELA intervjuskärmen
(InterviewSimulatorTTS) och HELA feedbacksidan (FeedbackPage) – rubriker,
delningskortet, datumformat och rolltitel, inte bara AI-texten.

REGEL: en session som hölls på engelska presenteras på engelska, hela vägen.
Halvöversatt är inte bättre än oöversatt – svenska rubriker över engelsk text
ser bara ofärdigt ut. Feedbacksidan läser `feedback.language`; saknat fält
(äldre feedback) = svenska. Texten ligger i `lib/feedbackCopy.js` och
delningsstatusen i `lib/sharing.js` (`describeShareStatus(feedback, language)` –
utan argument blir det svenska, så befintliga anrop är oförändrade).
Rolltiteln sparas på feedback-dokumentet på sessionens språk.

### Vad som INTE byter språk
Dashboard, uppdragsvyn (JobPage/Förberedelse), kompetensbanken, säljarvyerna.
Funktionen heter intervjuspråk, inte appspråk.
Sidor som listar sessioner på BÅDA språken – uppdragets Historik och säljarens
"Delad feedback" – förblir svenska och märker engelska sessioner med "EN".
Det är medvetet: en blandad lista kan inte ha ett språk.

### Prompter (claude.js)
- `buildFeedbackSystemPrompt(language)` / `buildFeedbackConfigNote(config)` –
  POÄNGSKALAN 1–10 är MEDVETET kvar på svenska i båda språklägena. Den är en
  instruktion till modellen och skalan är finkalibrerad mot formuleringen;
  språkvalet ska styra prosan, inte hur strängt det bedöms.
- `buildQuestionsSystemPrompt(language)` – innehåller i BÅDA språklägena den
  uttryckliga instruktionen att `category` måste förbli exakt de svenska
  strängarna. Det är där datakontraktet upprätthålls i praktiken.
- `analyzeJobPosting()` har MEDVETET inget språkval. Kravbilden på uppdragssidan
  förblir svensk – det håller enum-risken borta från kravanalysen helt.

### Transkribering (api/whisper.js)
Språket läses från query (`?language=sv|en`), valideras mot en vitlista och
faller tillbaka på 'sv'. Kroppen är rå ljuddata, därför query och inte JSON.
Att ANGE språk är dokumenterat bättre än automatisk detektering (träffsäkerhet
OCH svarstid). TTS behöver ingen språkparameter – språket följer texten.
Ljudformatet läses från Content-Type (`resolveAudioFormat()`): WebM eller MP4 beroende
på webbläsare – se "Ljud och inspelning i Safari/iPhone".

⏳ `whisper-1` avvecklas 2027-02-26. Efterträdaren `gpt-transcribe` byter
`language` mot `languages` (array). Egen migrering, eget röktest.
Försökt 2026-10-25 (återställt): med `languages[]=sv` blev engelska fackord
försvenskade ("Azure DevOps" → "Asher Dovops"). Prova `languages` sv+en och/eller
`keywords`/`prompt` – och testa med fackord innan det går ut.

### Skydd mot tyst degradering
`findInvalidRequirementValues()` i gapAnalysis.js flaggar enum-värden utanför
den svenska värdemängden. `deriveGapBuckets` är MEDVETET oförändrad och
fortsätter normalisera tyst (bakåtkompatibilitet) – skyddet ligger BREDVID.
JobPage visar en varningsruta i stället för att rendera en helt normal men
felaktig sida med 0 % kravtäckning.

### Deploy
Vercel är kopplat till GitHub-repot och deployar `api/` vid push till main,
samtidigt som GitHub Actions deployar frontend till Pages – utan garanterad
ordning. Dela därför upp i TVÅ pushar: proxyn först (bakåtkompatibel), vänta på
grön Vercel-deploy, sedan frontend. Varje push till main går direkt till
produktion; CI kör INGA tester.

## Kompetensextraktion (claude.js)
- `CATEGORY_ENUM` (exporterad konstant) — 13 kategorier, enda sanningskällan:
  Mjukvaruutveckling & programmering | Systemintegration & middleware |
  IT-arkitektur & design | Testning & kvalitetssäkring |
  Microsoft 365 & Power Platform | Data & analys |
  Ledarskap & styrning | Projektledning & agila metoder |
  Affärsutveckling & försäljning | Kommunikation & presentation |
  Processutveckling & förbättring | Branschkunskap & domänexpertis | Övrigt
- `COMPETENCY_TOOL`: JSON schema med `category: { enum: CATEGORY_ENUM }` och `strength: { enum: ['Hög','Medel','Låg'] }`
- `extractCompetencies()`: tool_use med `tool_choice: { type: 'tool', name: 'save_competencies' }`, min 5 max 25
- `recategorizeCompetencies(competencies)`: skickar `[{title,description}]`, returnerar `[{title,category,tags}]` via samma tool_use-schema
- `sanitizeCompetencies()` — enda platsen kompetenser normaliseras → skickar { namn, beskrivning, taggar } — inga ID-fält
- Används i: analyzeJobPosting, analyzeInterviewFeedback, saveSession
- NO_ID_INSTRUCTION-konstanten läggs till i alla relevanta prompter
- `analyzeJobPosting()` returnerar (utöver jobTitle/company/questions): `summary`,
  `quickFacts` { kund, roll, miljö, fokus }, `sections` [{ heading, points[] }], och kärnan:
  `requirements` [{ requirement, importance:'hög'|'medel'|'låg', match:'stark'|'delvis'|'svag', note, howToAddress }].
  - KALIBRERING (rotorsaksfix mot inflation): match bedöms ÄRLIGT. stark = direkt påvisbar erfarenhet,
    delvis = angränsande/partiell, svag = lite/ingen. Brett senior-CV gör INTE allt 'stark'.
    howToAddress sätts för svag/delvis, skrivet som en erfaren kollega. max_tokens = 8000
    (höjt från 6000 för att minska JSON-trunkering på långa annonser). JSON extraheras via
    extractJsonObject() som kastar ett tydligt fel vid avklippt svar istället för rå JSON.parse-krasch.
  - analyzeInterviewFeedback normaliseras ALLTID via normalizeInterviewFeedback() innan retur:
    alla fält får säkra defaults (aldrig undefined) så Firestore-skrivningen inte kan kastas.
- lib/gapAnalysis.js (rena, enhetstestade):
  - `deriveGapBuckets(requirements)` → { styrkor(stark), förbered(delvis | svag&låg),
    prioritera(svag & hög|medel), coverage(=antal stark/antal krav), total }.
    Reconciliation: styrkor + förbered + prioritera === requirements.length. Ogiltiga värden normaliseras.
  - `resolveRequirements(job)` → requirements[] (job.requirements, annars härlett från gammal gapAnalysis:
    covered→stark, prep→delvis, critical→svag/hög). `coverageFromJob(job)` → { covered=stark, total, ratio }.
  - (kvar för bakåtkompat/tester) `normalizeGapAnalysis`, `computeCoverage`.
- lib/jobDescription.js (rena, enhetstestade): `cleanJobDescription(raw)` strippar dubblerat
  "Uppdragsbeskrivning:"-prefix + bevarar radbrytningar; `parseJobDescription(raw)` → block
  [{heading|list|paragraph}] med BEVARADE radbrytningar (tom rad = nytt stycke, rubrik/punkt-detektion);
  `resolveQuickFacts(job)` bygger pills (quickFacts, fallback company/jobTitle, filtrerar tomma).
- Match-badgen "Matchning: X av Y krav" på uppdragskorten (Home/Konsult/Pending) använder coverageFromJob(job)
  (X = starkt matchade krav) → funkar för både nya och äldre jobb.
- "🔄 Uppdatera analys" i JobPage kör analyzeJobPosting och skriver requirements + summary + sections
  + quickFacts (genererar nya fält för befintliga jobb). JobCreate sparar samma fält vid skapande.

## CV per uppdrag – arkitektur & UI
Flöde (säljare): skapa konsult → lägg till uppdrag → koppla CV till uppdraget.
- `lib/cvs.js` (REN, enhetstestad – cvs.test.js): `buildCvData`, `groupLegacyCompetencies`
  (gamla banken → CV per sourceFile, manuella i "Manuellt tillagda kompetenser", STABILA id:n
  `legacy_<hash>` så samtidiga migreringar inte dubblerar), `resolveJobCv(job,cvs)` →
  'linked'|'none'|'missing', `trainingReadiness(job,cvs)` → reason 'no-cv'|'cv-missing'|
  'no-questions' + `READINESS_MESSAGE`, `jobsUsingCv`/`cvUsageMap`, `buildCvLinkUpdate`,
  `linkCvToJob({job,cv,analyze,save})` (beroenden injiceras), pending-arrayhjälpare.
- `lib/cvStore.js` (Firestore, testad mot minnes-Firestore – cvStore.test.js): ETT gränssnitt,
  två adaptrar: `createUserCvStore(uid)` och `createPendingCvStore(email)` med
  list/get/create/rename/remove/addCompetency/removeCompetency/saveJob. Sidorna vet inte var datan ligger.
  - `list()` kör `migrateLegacyCompetencies` först (en TRANSAKTION per CV-grupp som bara flyttar
    omärkta kompetenser → samtidiga öppningar kan inte dubblera; nya omärkta läggs TILL i befintligt
    CV, skriver aldrig över; blockerar aldrig vyn). Körs när konsulten ELLER säljaren öppnar en vy.
  - Väntande profiler: `competencies[]` lämnas orörd, `competenciesMigrated: true` hindrar ny
    konvertering (annars skulle ett raderat CV komma tillbaka).
  - `remove(cvId)` raderar CV:t och sätter cvId:null på dess uppdrag i SAMMA batch/skrivning.
- KOPPLA/BYTA CV kör om analysen (krav, summary, sections, quickFacts, svenska frågor) mot CV:t
  och nollställer questionsEn/jobTitleEn (skapas om lat). Kopplingen sparas FÖRST när analysen
  lyckats → cvId och analys kan aldrig hamna i otakt. Feedback/historik rörs inte.
  "🔄 Uppdatera analys" analyserar mot det KOPPLADE CV:t (rör inte frågorna, som förut).
- Komponenter: `JobCvPicker` (CV-val per uppdrag, byte kräver inline-bekräftelse, "+ Ladda upp
  nytt CV för det här uppdraget" laddar upp OCH kopplar), `JobCvCard` (uppdragskort i säljarvyerna),
  `CvLibrary` (CV-överblick: namn/byt namn, datum, antal, "Används i", visa kompetenser,
  + lägg till kompetens, radera med varning om berörda uppdrag), `AddCompetencyModal`,
  `CompetencyList` (REN visningskomponent för ett CV:s kompetenser, borttagning på index),
  `FileUpload({ store })` (skapar ett CV – ingen dubblettkoll mot andra CV:n). Hook: `lib/useCvs.js`.
- Sidor: "Mina CV" (CompetencyBank.jsx, route /kompetensbank behålls, navbar "Mina CV").
  KonsultProfilPage + PendingProfilPage: flikar Uppdrag (FÖRST, default) | CV | (Delad feedback).
  JobCreate: "CV för uppdraget"-val (ett enda CV förväljs, annars "Koppla CV senare") + "Ladda upp CV"
  som väljer en FIL (laddas inte upp direkt). Vid "Analysera CV och uppdrag" körs ETT svep via
  `lib/jobCreation.js` `createJobFromPosting()`: CV tolkas → sparas → uppdraget analyseras mot det →
  sparas kopplat. Misslyckas analysen efter att CV:t sparats bär felet `savedCv` → sidan väljer det
  sparade CV:t så nästa försök inte laddar upp samma fil igen.
- STEGVISNING (`lib/progressSteps.js` + hook `useProgressSteps`): riktiga FASER (cv → cv-save → job →
  save → done) rapporteras av koden; understeg inom en fas tickar på TID ("Plockar ut kompetenser",
  "Matchar krav mot CV:t", "Skapar intervjufrågor"…) men kan ALDRIG springa förbi sin fas.
  Kalibrerat mot riktiga anrop: CV-tolkning ≈ 20 s, uppdragsanalys 45–160 s (varierar kraftigt). Används av JobCreate,
  FileUpload och JobCvPicker (kompakt steg-rad vid koppling/byte).
  JobPage: CV-raden under headern (alla roller), Starta spärrad + förklaring utan CV, Förberedelse
  döljer kravtäckning/styrkor utan CV (äldre analys mot gamla banken visas medvetet inte).
  Home: kort visar "Koppla CV för att träna", matchning visas bara med kopplat CV.
  InterviewSimulatorTTS: läser users/{uid}/cvs/{cvId}; utan CV → lugn inforuta (copy.cvRequired),
  spärrar även direktlänkar. SäljarePage räknar "CV" (countUserCvs inkl. ej migrerade grupper).
- Färg: ingen-CV-läget är NEUTRALT lila (#8064ad-kant), aldrig amber/röd.
- BORTTAGET: samlad kompetensbank, "Kategorisera om", "Töm kompetensbank", dubblettkoll över
  CV:n. `recategorizeCompetencies()` finns kvar i claude.js men används inte.
- CATEGORIES i CompetencyList har 13 poster med namn som matchar CATEGORY_ENUM; categorize()
  läser `comp.category` först, sedan tagg-matchning.

## Intervju state machine (InterviewSimulatorTTS)
States: CONNECTING → AI_SPEAKING → WAITING_FOR_USER → RECORDING → PROCESSING → PREPARING_NEXT → (loop eller FINISHED)
- CONNECTING: grå ring snurrar, ingen knapp (visas ENBART vid greeting)
- AI_SPEAKING: blå ring pulsar, frågetext visas, ingen knapp  
- WAITING_FOR_USER: grön ring stillastående, "Din tur", klick-knapp
- RECORDING: röd ring pulsar, klick-knapp "Klar"
- PROCESSING: vit ring snurrar (Whisper), pulserande text, ingen knapp
- PREPARING_NEXT: vit ring snurrar (TTS-fetch), pulserande text, ingen knapp
- FINISHED: teal ring, sparar feedback → navigate till /feedback/
- speakText() signalerar AI_SPEAKING när playback börjar (inte vid fetch)
- Inspelning är click-toggle (inte push-to-hold), minimum 1 sekund
- Simulatorn auto-startar intervjun när jobb laddas (inget "Starta"-steg)
- Refs: transcriptRef, currentQuestionIndexRef, activeQuestionsRef, recordingStartRef, streamRef

## Avbryt-flöde (InterviewSimulatorTTS)
- "✕ Avsluta intervju" (röd text, ingen bakgrund) visas i övre högra hörnet i ALLA states utom FINISHED
- Klick → inline-bekräftelse: "Avsluta intervjun? Ditt svar sparas inte." + [Fortsätt] / [Ja, avsluta]
- Bekräftelse kör endInterview() → cleanup → navigate(-1)
- streamRef används för korrekt cleanup av mikrofon-stream vid unmount och abort

## TTS / Röst (OpenAI Realtime sedan 2026-12)
- Modell: `gpt-realtime-2.1-mini` (OpenAI Realtime, WebSocket) – ersätter tts-1-hd, som OpenAI
  stänger 2027-01-06 (även tts-1 och gpt-4o-mini-tts). OpenAI har INGEN ren TTS-efterträdare.
- VALET (2026-12-21): blindtest i webbläsaren (`scripts/rosttest/`, `node scripts/rosttest/generate.mjs`)
  med appens riktiga repliker, sv + en, inkl. "24/7" och "Azure DevOps". tts-1-hd fick 0 av 4 val,
  Realtime mini 2, Gemini 3.8 Flash TTS 2. Realtime valdes: lika snabb som i dag (~3,5 s/replik),
  samma leverantör och nyckel, ingen ny integritetsfråga. (Gemini: 5,2 s, förhandsversion, ny
  leverantör.) Tidigare underkänt: Google Chirp 3 HD (robotaktig svenska), Azure (för få svenska röster).
- `api/_tts-core.js` (ren, enhetstestad – ttsCore.test.js; anslutningen injiceras):
  - `buildRealtimeMessages()`: session.update (bara ljud, PCM16 24 kHz, röst) + response.create där
    TEXTEN LIGGER I INSTRUKTIONEN – inte som användarmeddelande, som modellen kan frestas att besvara.
  - ORDAGRANNHETSVAKT: modellen är en samtalsmodell och KAN lägga till ord (blindtestet: "Här kommer
    frågan som du kan läsa upp rakt." i 1 av 12 klipp). `checkVerbatim()` jämför modellens egen
    utskrift med texten ord för ord (tolerans max(2, 10 %) – "24/7" utskrivet som ord ska inte ge
    omförsök). Avvikelse → EN ny körning; avviker båda spelas det klipp som avvek minst (hellre det
    än ett fel mitt i intervjun).
  - `pcm16ToWav()`: svaret är `audio/wav` (≈48 kB/s, en lång hälsning ≈1 MB – långt under Vercels 4,5 MB).
  - Röster: `mapVoice()` – appens kvinnliga namn (shimmer/nova/alloy) → `marin`, manliga
    (onyx/echo/fable) → `cedar`. Det var de rösterna ägaren lyssnade på. Klienten (interviewScript.js)
    är orörd och skickar fortfarande de gamla namnen; intervjuarens NAMN varierar som förut.
  - Tidsgräns 40 s per försök, avbrott från klienten stänger anslutningen till OpenAI.
  - TAK (samma som tts-1-hd hade): text ≤ 4096 tecken (= appens TTS_MAX_INPUT), förfrågan ≤ 64 kB
    (annars 413), ljud ≤ 4 MB (under Vercels 4,5 MB) – annars avbryts uppläsningen.
- `api/tts.js`: samma grind och samma förfrågan `{ text, voice, language }` som förut. Loggar längd,
  tid, försök och ordagrannhet – aldrig texten. `vercel.json`: maxDuration 60.
- Klienten läser ljudtypen från svarets Content-Type (InterviewSimulatorTTS speakText) – fungerar
  med både gamla MP3-proxyn och nya WAV-proxyn.
- DEPLOYORDNING (OMVÄND mot vanligt): FRONTEND FÖRST (tål båda proxyversionerna), vänta tills
  Pages är ute, SEDAN api/ till Vercel. Med proxyn först skulle gamla klienten märka WAV som MP3.
- Lokalt regressionstest: `npm run dev:rost` – startar api/tts.js på localhost:3939 och appen, där
  BARA rösten går lokalt (Claude/Whisper via produktionsproxyn). `VITE_DEV_TTS_URL` läses bara i
  utvecklingsläge (`resolveTtsUrl`) och är bevisat borta ur produktionsbygget. Checklista:
  docs/SMOKE_TEST_ROST.md.
- Riktiga anrop: `npx vitest run test/integration/tts.e2e.test.js` (6 repliker sv/en, ordagrant,
  ljudlängd, tid; OPENAI_API_KEY i .env.local). Verifierat även på Node 22 (Vercels körmiljö).
- Google-nyckeln (GOOGLE_TTS_API_KEY) i Vercel används inte och kan tas bort.
- DRIFT (Driftöversikten, sektionen "Intervjuarens röst", `summarizeVoice()` i lib/diagnostics.js):
  proxyn skickar rubrikerna `X-Tts-Engine`, `X-Tts-Attempts`, `X-Tts-Verbatim` (ok|avvek|okand;
  exponerade via CORS i _auth.js – aldrig text). Simulatorn loggar `tts_retry` (info) när en replik
  gjordes om, och `session_completed` bär ttsCount/ttsAvgMs/ttsMaxMs/ttsEngine (`ttsSummary()`).
  Sektionen visar snittid per replik (varnar > 6 s; tts-1-hd låg på ~3,5 s), röstfel, omgjorda
  repliker och avvikelser som kvarstod efter omförsök – senaste 30 dagarna. Proxyns fel har egna
  diagnoser: voice-not-configured (OPENAI_API_KEY saknas), voice-timeout, voice-refused
  (t.ex. content_filter), voice-connection; voice-model-retired pekar på _tts-core.js.
- Efter sista svaret visar intervjun "Avslutar intervjun..." (inte "Förbereder nästa fråga...")
  medan avslutningen hämtas: `buttonStateForPhase(phase, { closing })`, state `isClosing`.

## IAM & Åtkomstkontroll

### Domäncheck (AuthGate.jsx)
- ALLOWED_DOMAIN = 'boulder.se'
- ADMIN_WHITELIST = ['christian.bjornegren@gmail.com']
- Ej tillåten → signOut() i signInWithGoogle() + felmeddelande (ALDRIG i onAuthStateChanged)
- Tillåten → skapa/hämta users/{uid} i Firestore

### Användarroller
- Firestore: users/{uid} → { email, name, role, createdAt }
- Roller: 'admin' | 'konsult' | 'saljare'
- Role sätts vid första inloggning; uppdateras ALDRIG automatiskt (bevara manuella ändringar)
- Admin-whitelist-mail får role: 'admin', övriga 'konsult'

### Contexts (AuthGate.jsx)
- AuthContext → Firebase User (eller null)
- UserContext → { user, role }
- useAuth() → Firebase User (bakåtkompatibelt)
- useUser() → { user, role }

### Skyddade routes
- RequireAuth: blockerar ej inloggade → SignInScreen
- RequireAdmin: blockerar ej admins → redirect /
- /admin kräver BÅDE RequireAuth + RequireAdmin
- /admin/drift kräver BÅDE RequireAuth + RequireAdmin

### Admin-UI (/admin → AdminPage.jsx)
- Hämtar alla docs från users-collection
- Sökfilter client-side (namn/e-post)
- Tabell: Namn | E-post | Roll (dropdown) | Ändrad
- Rollbyte → updateDoc + optimistisk lokal uppdatering + bekräftelsetoast 3s
- updatedAt: serverTimestamp() sätts vid rollbyte

### Driftöversikt (/admin/drift → DriftPage.jsx) — TEKNISK hälsovy
- Läser ENBART systemEvents (`collection(db,'systemEvents')`, orderBy createdAt desc).
  Läser INTE feedback. INGA betyg, INGEN feedbacktext, INGEN personrankning.
- Syftet är ROTORSAK, inte bara räkning. Varje fel översätts av `diagnoseEvent()`
  (lib/diagnostics.js, ren, enhetstestad) till klarspråk: vad hände, VAR felet ligger
  (användarens webbläsare / vår app / extern tjänst / nätet), trolig orsak och åtgärd.
  Ny feltyp som dyker upp som "Okänt fel" → lägg till en regel i DIAGNOSES + ett test.
- Uppifrån och ned:
  1. KPI:er via `summarizeEvents()`: slutförda totalt / 7d / 30d, aktiva konsulter, tekniska
     fel, felfrekvens = fel / (fel + slutförda). OFARLIGA avbrott (användaren lämnade mitt i
     en hämtning) räknas INTE som fel – de visas som en rad under siffran.
  2. "Hur går det för dem som startar?" (`summarizeFunnel()`): påbörjade → slutförda / avbröt
     själv / stoppade av fel / stängde sidan / ljud krävde tryck. Räknas från 2026-11, då
     `session_started` började loggas.
  3. "Vanligaste orsakerna" (`groupByDiagnosis()`): ett kort per rotorsak med antal, berörda
     personer, senaste tillfälle och åtgärd.
  4. "Senaste tekniska fel": utfällbara rader. Utfälld rad visar diagnosen, felsökningsunderlaget
     (`describeContext()`), förloppet fram till felet (trail) och allt som loggades i samma
     session (sessionId).
- "Kopiera felrapport" (`buildErrorReport()`): hela felet som text (underlag för
  rotorsaksanalys). Innehåller INGA namn, betyg eller intervjusvar. Sidan visar bara fakta –
  inga instruktioner om vart rapporten ska.
- Konsultnamn slås upp via users-collection enbart för läsbarhet (felets steg, ej prestation).
- Steg-etiketter: whisper | claude | tts | firestore | complete | mic | recorder | start | app |
  pending_migration.

### Navbar
- Utloggade användare ser ENBART loggan (ingen knapp i navbar – knappen finns på startsidan)
- Inloggade: Mina uppdrag | Mina CV | (Konsulter om säljare/admin) | (Användarhantering om admin) | (Driftöversikt om admin) | Om | Avatar | Logga ut
- SIDOMENY (Layout.jsx): mörk, 240 px, fast till vänster på desktop (≥1024 px) med logga +
  "Intervjucoach", menyval, och avatar + "Logga ut" längst ned (nås utan meny). Under 1024 px:
  app bar 56 px + utfällbar meny. Aktivt val: lila text på lila-tonad yta (aria-current="page").
  Utloggad: bara tool header med logga, och HELA utloggade startsidan är MÖRK (data-theme="dark"
  på Layouts yta) – inloggat läge är ljust. JobPage-breddtricket räknar av sidomenyn (desktop:w-[…]).
- /om (OmPage): synlig för alla inloggade, RequireAuth, innehåller Varför/Techstack/Byggt av

### Säljare-flöde
- SÄLJARE_WHITELIST = ['filip.almstrom@boulder.se'] — sätts vid första login
- /konsulter (SäljarePage): två listsektioner — aktiva konsulter (role='konsult') + väntande profiler (pendingProfiles-collection)
  - "+ Förbered ny konsult" → modal (namn + @boulder.se e-post) → skapar pendingProfiles/{email}-doc → navigerar till /konsulter/pending/:email
- /konsulter/:uid (KonsultProfilPage): tabs Kompetensbank (read-only accordion + CV-upload + add-modal) + Uppdrag (klickbara kort → JobPage)
  - FileUpload accepterar targetUid-prop och sparar under den uid:n
  - FileUpload accepterar onSuccess-callback för att trigga refresh
  - Uppdragskort navigerar till /jobb/:jobId med { state: { targetUid } } som kontext
- /konsulter/pending/:email (PendingProfilPage): FÖRE /konsulter/:uid i App.jsx-routes
  - Banner: konsulten har inte loggat in än
  - Tab Kompetensbank: läser pendingProfiles/{email}.competencies, CV-upload via PendingFileUpload (sparar via arrayUnion), add-modal
  - Tab Uppdrag: läser pendingProfiles/{email}.jobs
  - "+ Skapa nytt uppdrag åt konsulten" → navigate('/jobb/ny', { state: { pendingEmail, pendingName } })
- JobCreate: läser location.state.pendingEmail/pendingName om satt
  - Hämtar kompetenser från pendingProfiles/{email}.competencies istället för users-subcollection
  - Sparar jobb via arrayUnion till pendingProfiles/{email}.jobs (med genererat id-fält)
  - Navigerar till /konsulter/pending/:email efter save
- AuthGate → `lib/pendingHandover.js` `migratePendingProfile(uid, email)` (bruten ur AuthGate så
  E2E-testet kör samma kod): kopierar pendingProfiles/{email} → users/{uid}/cvs (SAMMA id) + jobs (cvId bevaras) →
  raderar pending-doc → sätter profileActivated=true

### Överlämning av förberedd profil (pendingMigration)
- `lib/pendingMigration.js` (ren, enhetstestad): `buildMigrationPlan()` → { cvs:[{id,data}],
  jobs, total }: CV:n behåller id + createdAt, äldre competencies[] grupperas till CV:n,
  uppdrag strippas på createdAt+id (cvId bevaras); `fitsInOneBatch()`
  vaktar Firestores tak på 500 operationer; `filterAwaitingLogin()` används av
  säljarvyn; `normalizeEmail()` för jämförelser.
- ATOMÄRT: skrivningarna OCH raderingen av pending-dokumentet ligger i SAMMA
  writeBatch. Antingen landar allt eller ingenting. Tidigare var `batch.commit()`
  och `deleteDoc()` två skilda operationer – gick den ena igenom men inte den
  andra blev konsulten kvar som BÅDE aktiv och väntande, med data på vift.
- KÖRS VID VARJE INLOGGNING, inte bara den första. Två skäl:
  1. Självläkning. Misslyckas överlämningen en gång (t.ex. odeployad regel)
     strandades konsulten tidigare för alltid, eftersom migreringen var inlåst
     bakom `if (!snap.exists())`.
  2. En säljare kan förbereda en profil åt någon som REDAN har konto. Den datan
     nådde tidigare aldrig fram.
  Ofarlig att köra om: en lyckad körning raderar sitt eget underlag.
- FÖLJD ATT KÄNNA TILL: ligger ett pending-dokument kvar för någon som redan har
  konto kommer datan att slås ihop med det hen redan byggt vid nästa inloggning.
  Ska det inte ske måste dokumentet raderas först.
- SäljarePage filtrerar bort profiler vars e-post matchar ett befintligt
  konsultkonto – listan heter "inväntar inloggning", och den som har konto
  inväntar inte inloggning. Utan filtret kan samma person synas i båda listorna.
- VIKTIGT: regeln som tillåter konsulten att läsa+radera sin EGEN pending-profil
  deployades först 2026-09-14. Den låg odeployad från juli, vilket gjorde att
  varje förstagångsinloggning fick PERMISSION_DENIED. Firestore avslöjar inte om
  dokumentet finns vid nekad läsning, så AuthGate kastade före `exists()` – även
  för konsulter helt utan förberedd profil. Det blåste upp felfrekvensen i
  Driftöversikten med falska `pending_migration`-fel.
- Home.jsx Dashboard: visar onboarding-checklista om profileActivated=true (se Dashboard
  onboarding ovan) – ersätter den tidigare gröna engångsbannern

### Firestore Security Rules (firestore.rules)
- Roller: admin kan läsa/skriva alla users; säljare kan läsa users + jobb + kompetenser; owner kan allt i sitt eget träd
- users/{uid}/cvs/{cvId}: samma som jobs – owner, admin och säljare läser+skriver (säljaren
  förbereder CV:n och kopplar dem). Annan konsult nekas. MÅSTE DEPLOYAS före frontend
  (annars får CV-vyerna PERMISSION_DENIED): `firebase deploy --only firestore:rules`.
- feedback-subcollection (SAMTYCKESSTYRD, specifik path-regel):
  - read:   owner ELLER ((säljare||admin) OCH resource.data.sharedWithSeller == true)
  - create: owner, MED expiresAt ≤ nu + 31 d och UTAN transcript
  - update: owner, ENBART sharedWithSeller/sharedAt (konsulten slår på/av delning)
  - delete: owner ELLER admin
  - Admins GENERELLA läsrätt till all feedback är BORTTAGEN. Admin ser bara delad feedback.
- Den gamla rekursiva `/{path=**}/feedback`-regeln (admin läser ALL feedback) är
  BORTTAGEN. Driftvyn läser inte längre feedback, och säljaren läser delad feedback
  PER JOBB: `query(collection(...,'feedback'), where('sharedWithSeller','==',true))`
  — den specifika path-regeln räcker, queryn MÅSTE filtrera på sharedWithSeller==true.
- systemEvents: create om inloggad och request.resource.data.uid == auth.uid;
  read endast admin; update/delete alltid false (oföränderlig logg).
- pendingProfiles: admin + säljare har full åtkomst. DESSUTOM får en konsult `get`+`delete`
  på SIN EGEN pending-profil (doc-id == request.auth.token.email.lower()) — krävs för
  förstagångs-migreringen i AuthGate (annars nekas läsningen och säljar-förberedda
  kompetenser/uppdrag migreras ALDRIG → tomt konto). Ingen create/update för konsult (self-cleanup only).
  Bevisat i test/rules (konsult self-read/delete OK, cross-read nekas, create/update nekas).
- firebase.json pekar på firestore.rules; emulators.firestore satt (port 8080) för regeltester
- VIKTIGT: regeländringar måste DEPLOYAS separat – `firebase deploy --only firestore:rules
  --project interview-prep-81cb6`. En odeployad regel ger "Missing or insufficient
  permissions" i appen även om firestore.rules är korrekt lokalt. (Drift-buggen 2026-06-13
  berodde på att systemEvents-regeln aldrig deployats – inga regeländringar behövdes.)
- DriftPage gör en ENKEL collection-query (`collection(db,'systemEvents')` + orderBy),
  inte collectionGroup → `match /systemEvents/{eventId}` räcker, ingen rekursiv regel behövs.
- isAdmin()/isSaljare() jämför mot exakt gemener: produktionens admin har role=='admin',
  säljare role=='saljare' (verifierat mot Firestore).

### Delning / dataintegritet (samtyckesflöde)
- lib/sharing.js (rena hjälpare): describeShareStatus(), buildShareUpdate(), toDate()
- FeedbackPage: ShareCard med toggle "Dela denna feedback med din säljare" (AV default).
  På → updateDoc({sharedWithSeller:true, sharedAt:serverTimestamp()});
  Av → updateDoc({sharedWithSeller:false, sharedAt:null}). Status visas ("Delad sedan
  {datum}" / "Privat"). Integritetstext överst. Toggle visas BARA för ägaren.
- FeedbackPage läser targetUid från location.state — säljare/admin tittar på konsultens
  delade session (uid = targetUid ?? auth.currentUser.uid); toggle döljs då (isOwner=false).
- JobPage Historik: diskret "Delad"-chip per delad session.
- KonsultProfilPage: tredje tab "Delad feedback" — itererar konsultens jobb och kör
  per-jobb-query (where sharedWithSeller==true), länkar till /feedback/:jobId/:id med
  state {targetUid}. Tomt → "Konsulten har inte delat någon feedback."

### Teknisk driftloggning (lib/systemEvents.js)
- buildSystemEvent() (ren): normaliserar payload, klipper message till 500 tecken,
  tvingar severity till 'info'|'error'. summarizeEvents() (ren): driftaggregat.
- logSystemEvent(): fire-and-forget skriv till systemEvents; kräver inloggad (egen uid);
  sväljer alla egna fel (try/catch) — blockerar ALDRIG användarflödet.
- InterviewSimulatorTTS loggar pipeline_error per steg (whisper/tts/claude/firestore/mic/
  recorder) + session_started, session_completed, session_aborted och audio_blocked (info).
  Ny feedback skapas med sharedWithSeller:false, sharedAt:null.
- FELSÖKNINGSUNDERLAG (lib/diagnostics.js): `logSystemEvent()` lägger alltid till
  `collectEnvironment()` (enhet, webbläsare, appversion, nät, sida) och simulatorn lägger till
  `sessionContext()` (sessions-id, läge, fråga, inspelningsformat, HTTP-status, tjänstens
  svar, trail). `createSessionTrail()` håller första händelsen + de 39 senaste.
  `sanitizeContext()` släpper BARA igenom CONTEXT_FIELDS (vitlista), klipper strängar och
  kastar nästlade värden – ett nytt fält måste läggas i vitlistan för att sparas. Aldrig
  betyg, transkript eller svar. Firestore-regeln kräver bara rätt uid, så nya fält behöver
  ingen regeldeploy.
- `installGlobalErrorLogging()` (main.jsx) fångar fel UTANFÖR intervjun (window.onerror,
  unhandledrejection) som `client_error`/step 'app'. `shouldLogClientError()` filtrerar brus
  och avbrutna hämtningar.
- Appversion: `__APP_VERSION__` sätts i vite.config.js (`<datum>-<commit|lokal>`) och följer
  med varje händelse – så det syns om ett fel kom före eller efter en fix.

### Tester
- Vitest enhetstester (test/unit/, körs utan emulator): `npm test`
  - sharing.test.js + systemEvents.test.js + onboarding.test.js + gapAnalysis.test.js
    + jobBriefing.test.js + claude.test.js (extractJsonObject/normalizeInterviewFeedback/
    sanitizeCompetencies) + userData.test.js (rensning, mockad Firestore) + interviewPhase.test.js
    + language.test.js + interviewScript.test.js + claudePrompts.test.js + gapAnalysisGuard.test.js
    + feedbackCopy.test.js + pendingMigration.test.js + cvs.test.js + cvStore.test.js
    + jobCreation.test.js (svep-orkestrering + progressSteps)
    + diagnostics.test.js (enhetstolkning, diagnoser för de verkliga produktionsfelen, tratt,
      felrapport) + recording.test.js (inspelningsformat, mikrofonfel, tyst WAV, proxyns format).
    + retention.test.js (lagringstid, raderingstext)
    + kravspec.test.js (kravmallens datakontrakt, lägga till/ta bort) + xlsxText.test.js
      (Excel-läsning, byggd .xlsx) + kravspecFlow.test.js (nytt uppdrag/CV-byte med och UTAN
      kravmall, prompter, stegvisning) + ttsCore.test.js (Realtime-rösten: röster, WAV, ordagrannhetsvakt,
      omförsök, fel/tidsgräns/avbrott, lokal proxy bara i dev, driftrubriker, tak för text/ljud). 653 tester i 25 filer (inkl. proxyAuth.test.js). (vite.config.js sätter dummy VITE_FIREBASE_*-env för test så moduler som
    initierar Firebase-SDK:t vid import laddar utan .env – rör INTE `vite build`.)
  - VIKTIGT: testmiljön har INGEN DOM-rigg (ingen jsdom, inga setupFiles). Alla
    tester måste vara rena Node-tester – inget får bero på React-rendering.
  - Språkstödets tester bevisar två saker särskilt: att de SVENSKA replikerna är
    ordagrant oförändrade (regressionslås i interviewScript.test.js) och att
    kategorivärdena förblir svenska i BÅDA språklägena (claudePrompts.test.js).
- Firestore-regeltester (@firebase/rules-unit-testing mot emulatorn): `npm run test:rules`
  - test/rules/firestore.rules.test.js bevisar samtyckesgrindning + systemEvents-åtkomst
    + pendingProfiles-migreringsåtkomst (konsult self-read/delete) + CV-åtkomst
    (users/{uid}/cvs: ägare/säljare/admin ja, annan konsult/utloggad nej) + lagringstid
    (feedback utan/för långt expiresAt, med transcript, flyttat datum nekas). 52 tester.
  - Kräver Java/Firestore-emulatorn; körs via `firebase emulators:exec --only firestore`.
- KRAVMALL, RIKTIGA Claude-anrop (test/integration/kravspec.e2e.test.js, ingen emulator):
  `npx vitest run test/integration/kravspec.e2e.test.js`. Bygger en .xlsx med påhittad konsult,
  läser den, kör kravanalysen (AWS-kravet får INTE "stark" trots Ja i mallen) och skapar tekniska
  frågor på svenska och engelska (högst 40 ord, aldrig poäng). `KRAVMALL_FIL=/sökväg` läser en egen mall och skriver bara antal.
- END-TO-END (test/integration/cvFlow.e2e.test.js): `npm run test:e2e`. RIKTIGA Claude-anrop
  (nyckel från .env.local, kostar ~6 anrop, tar ~5 min) + Firestore-emulatorn med RIKTIGA regler,
  varje steg som rätt roll. Täcker: nytt uppdrag + nytt CV i ett svep, byte av CV (matchningen
  sjunker mätbart: Android-CV 11/12 stark → PL-CV 2/12), feedback mot CV:ts kompetenser, radera CV
  → spärr, väntande profil → inloggning (kopplingen överlever), migrering av gammal bank (inga
  dubbletter vid samtidiga öppningar), annan konsult nekas. Bara lib/firebase.js byts mot emulatorn;
  mammoth översätts till Node-bygget i testet (appen använder browser-bygget). Hoppas över utan nyckel.
- Manuella röktest-checklistor (det som ej kan automatiseras):
  - docs/SMOKE_TEST.md (delning/drift, ljudkedjan)
  - docs/SMOKE_TEST_ONBOARDING.md (förstagångsupplevelse: utan data / uppdrag utan träning / genomförd träning)
  - docs/SMOKE_TEST_CV.md (CV per uppdrag: säljarflöde, överlämning, träningsspärr, äldre data)
  - docs/SMOKE_TEST_GAPANALYSIS.md (gap-analys: äldre jobb / nytt jobb med criticalGaps / utan gaps)
  - docs/SMOKE_TEST_JOBPAGE.md (executive briefing: äldre jobb / nytt jobb efter "Uppdatera analys" / smal vs bred skärm)
  - docs/SMOKE_TEST_KRAVMALL.md (kravmall: nytt uppdrag, befintligt uppdrag, teknisk intervju,
    uppdrag utan kravmall)
  - docs/SMOKE_TEST_MOBILE.md (mobil: layout i smalt fönster, ljud i Safari, riktig iPhone efter
    deploy, Driftöversiktens felanalys)
- Webbläsarkörning av intervjun (2026-11, ej incheckad rigg): headless Chrome mot emulatorer med
  röst/transkribering/Claude besvarade lokalt. Bevisade hela flödet, tryck-knappen, MP4-vägen,
  felvägarna och att avbrott inte loggas som fel. Safaris regler var SIMULERADE – ersätter inte
  ett riktigt iPhone-test.

## Konventioner
- Svenska i hela UI
- Pusha aldrig till main utan att testa lokalt först
- Uppdatera alltid CLAUDE.md efter varje förändring som påverkar 
  arkitektur, datamodell eller viktiga beslut
