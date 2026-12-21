# Röktest: intervjuarens röst (OpenAI Realtime)

Före produktion. Ta ungefär 15 minuter. Kör lokalt: `npm run dev:rost` och öppna http://localhost:5173.
Rösten går då via den NYA proxyn på din dator; allt annat som vanligt.

## 1. Svensk intervju, kvinnlig och manlig röst
Starta en intervju (3 frågor räcker). Gör om tills du hört både en kvinnlig och en manlig intervjuare
(namnet visas överst – Maria/Anna/Sara eller Erik/Johan/Anders).
- [ ] Hälsningen spelas upp utan märkbart längre väntan än förut
- [ ] Rösten läser EXAKT det som står på skärmen – inga egna inledningar eller kommentarer
- [ ] Fackord (t.ex. Azure, DevOps, CI/CD) och siffror låter rimligt
- [ ] Övergången "Tack. Fråga 2 av 3…" och avslutningen fungerar
- [ ] Svaret spelas in, transkriberas och feedbacksidan visas som vanligt

## 2. Engelsk intervju
Välj English i konfigurationen.
- [ ] Engelsk röst, samma kontroller som ovan

## 3. Avbrott
- [ ] "Avsluta intervju" medan intervjuaren pratar → ljudet tystnar direkt, inga två röster samtidigt

## 4. Safari (WebKit-reglerna för ljud)
Öppna http://localhost:5173 i Safari på Macen och starta en intervju.
- [ ] Hälsningen spelas upp (WAV i stället för MP3 – ska fungera utan tryck-knappen)

## Efter deploy (riktig iPhone)
- [ ] En kort intervju i telefonen – hälsningen hörs, svar spelas in, feedback visas
- [ ] Driftöversikten: inga nya fel med steg "tts"
