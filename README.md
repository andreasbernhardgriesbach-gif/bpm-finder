# BPM Finder

Web-App (PWA) fürs Handy: erkennt das Tempo laufender Musik über das Mikrofon – zum Auflegen und um Platten mit ihren BPM anzuschreiben. Zielplattform: **Android (Chrome)**. Läuft im Browser, lässt sich als App installieren und funktioniert offline. Hosting: GitHub Pages.

## Funktionen (v0.4)
- **AUTO**: Hört ständig zu, rastet nach ca. 6–8 s ein und **springt danach nicht mehr mit**. Der Wert wird nur noch langsam verfeinert (gewichteter Median).
- **TAP**: Tap-Tempo mit Ausgleichsgerade (genauer als ein Durchschnitt), Ausreisser starten neu.
- **Tap→Auto**: Dein Tap wird zur Führung, Auto sucht dann nur noch ±6 % um diesen Wert und liefert die Nachkommastelle.
- **÷2 / ×2** sowie anklickbare **Alternativen** (halbes/doppeltes Tempo, Triolen).
- **BPM-Bereich** frei einstellbar (Standard 40–180), dazu Genre-Presets.
- **Broken-Beat-Modus**: 14-s-Fenster statt 10 s, die Takt-Ebene zählt mehr.
- **Songwechsel**: Neu einrasten bei Stille (> 1,5 s) oder einem stabil anderen Tempo (ca. 3,5 s). Abschaltbar.
- **Bildschirm an** (Screen Wake Lock).
- **Sparanzeige**: Nach 15 s bis 2 min ohne Antippen nur noch BPM-Zahl, Status («Suche», «Gelockt») und grüner Sicherheitsbalken auf Schwarz (OLED spart Strom), Helligkeit in der Android-App gedämpft (15 %), Zahl hell, Anzeige wandert jede Minute leicht. Erstes Antippen weckt nur.
- **Takt-Blinker** zur Kontrolle, ob das erkannte Tempo wirklich passt.

## Algorithmus
1. **Onset-Hüllkurve**: FFT 1024 / Hop 256 (~172–188 Bilder/s), logarithmisch komprimierter *Spectral Flux* in 3 Bändern (Bass/Kick, Mitten/Snare, Höhen/Hats). Handy-Mikros sind im Bass schwach, darum zählen Mitten und Höhen voll mit. Echo-Unterdrückung, Rauschfilter und Auto-Gain sind ausgeschaltet.
2. **Autokorrelation** der Hüllkurve, normiert.
3. **Harmonien-Summe** für jeden BPM-Kandidaten in 0,05er-Schritten: Beat, 2 Beats, 3 Beats und Takt (4 Beats). Im Broken-Beat-Modus zählen 2 Beats und der Takt am meisten – Kick und Snare liegen dort nicht auf jedem Schlag, aber der Takt wiederholt sich zuverlässig.
4. **Tempo-Prior** (log-gauss um 120 BPM, innerhalb des Bereichs) gegen Oktavfehler, optional die **Tap-Führung**. Danach parabolische Verfeinerung, damit die Nachkommastelle stimmt.
5. **Tracker**: Eingerastet wird erst, wenn 5 Schätzungen innerhalb von ±2 % übereinstimmen. Danach werden halbes und doppeltes Tempo als «gleich» behandelt (kein Flattern). Ein Wechsel gilt erst nach 7 übereinstimmenden Abweichungen.

### Warum Broken Beat schwierig ist – und was hilft
- Ohne Kick auf jedem Schlag ist die Beat-Periodizität schwach, die Takt-Periodizität bleibt aber stark. Darum gibt es die Harmonien-Summe und das längere Fenster.
- **Oktav-Mehrdeutigkeit** (87 oder 174? 52 oder 104?) lässt sich bei einem Bereich wie 40–180 nicht vermeiden, weil der Bereich mehr als 2 Oktaven umfasst. Abhilfe: einen engeren Bereich wählen (Max < 2 × Min), ÷2/×2 drücken oder per Tap→Auto führen.
- Swing und Shuffle verschieben nur die Offbeats. Beat und Takt bleiben periodisch und werden darum korrekt erkannt (getestet mit Swing 12–25 %).

## Tests
```
npm test
```
Synthetische Patterns: House, Broken Beat mit Swing, ein spärlicher Broken Beat, DnB, Hip-Hop mit Swing, Tap-Führung, Songwechsel 124 → 98, Rauschen (darf nicht einrasten) und Tap. Die Tests laufen bei jedem Push über GitHub Actions.

## Android-App (APK)
Bei jedem Push baut GitHub Actions ein APK (Capacitor) und hängt es an das Release **Releases → BPM Finder vX.Y.Z**.
Installation: Das APK auf dem Handy herunterladen, öffnen und «Aus dieser Quelle zulassen» bestätigen.

- Signiert wird mit einem festen Test-Schlüssel (`android/app/bpm-debug.keystore`). So lassen sich Updates einfach drüberinstallieren.
- Für den Play Store oder einen privaten Schlüssel: die Secrets `KEYSTORE_BASE64`, `KEYSTORE_PASSWORD`, `KEY_ALIAS` und `KEY_PASSWORD` setzen. Danach wird automatisch damit signiert. Achtung: Beim Wechsel des Schlüssels muss die App einmal deinstalliert werden.
- Version in `package.json` erhöhen, dann entsteht ein neues Release.

## Deployment (GitHub Pages)
1. Repo auf GitHub anlegen und pushen.
2. Settings → Pages → *Deploy from branch* → `main` / root.
3. Auf dem Android-Handy in Chrome `https://<user>.github.io/<repo>/` öffnen → Menü ⋮ → «App installieren».

HTTPS ist Pflicht für den Mikrofonzugriff – GitHub Pages erfüllt das.

## Bekannte Grenzen (Android)
- Das Mikrofon läuft nur, solange die App im Vordergrund ist.
- Bei sehr lautem Pegel im Club kann das Handy-Mikro übersteuern. Dann das Handy weiter weg halten. Der Pegelbalken hilft dabei.
- Manche Geräte filtern das Mikrofon trotz ausgeschalteter Verarbeitung. Falls der Lock schlecht ist: einen anderen Browser oder ein anderes Gerät testen.

## Roadmap
- [ ] Praxistest mit echten Platten (Liste: Platte, Soll-BPM, App-BPM) → Parameter feinjustieren
- [ ] Stille-Schwelle adaptiv statt fix −52 dBFS
- [ ] Mehrere Kandidaten-Hypothesen parallel verfolgen (Viterbi über die Zeit)
- [ ] Optionale Key-Erkennung (Tonart) fürs Anschreiben
- [ ] Natives Wrapping (TWA/Capacitor) für den Play Store, falls gewünscht
