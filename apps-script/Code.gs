/**
 * GEIS SVOZY - automaticky export objednavek svozu z Gmailu do Google Tabulky
 * ----------------------------------------------------------------------------
 * Cilova tabulka: https://docs.google.com/spreadsheets/d/1D1uE8Zs9_1l1joGrfpXaeG-DDHPG4C23MTp-Kj6dvLs/edit
 *
 * JAK NASADIT (jednorazove):
 * 1) Otevri tabulku GEIS SVOZY - evidence objednavek -> Rozsireni > Apps Script.
 * 2) Smaz vychozi obsah Code.gs a vloz cely tento soubor.
 * 3) Spust funkci "setupSheet" (autorizuj pristup ke Gmailu a Tabulkam).
 * 4) Spust funkci "runParserTests" - v logu (Ctrl+Enter / "Protokol spusteni")
 *    musi byt "VSE OK". Tim si overis, ze parser pocita spravne.
 * 5) Spust funkci "createTimeTrigger" JEDNOU - zalozi oba casovace
 *    (objednavky kazdou minutu, uklid stop kazdych 15 minut).
 *
 * ============================================================================
 * VERZE 5.0 (6.12.2026) - ZABEZPECENI DAT ZAKAZNIKU
 * ============================================================================
 *  - Skript se do databaze (Firestore) PRIHLASUJE vlastnim uctem
 *    "skript" (Firebase Authentication, e-mail + heslo). E-mail a heslo jsou
 *    ve "Vlastnostech skriptu" (Nastaveni projektu), NIKDY ne v tomto kodu:
 *        FB_SCRIPT_EMAIL     = e-mail uctu skriptu
 *        FB_SCRIPT_PASSWORD  = jeho heslo
 *    Diky tomu muze byt databaze zamcena pro vsechny ostatni.
 *  - Navrh objednavky v appce nese ID e-mailu (dokument ma stejne ID jako
 *    zprava v Gmailu -> stejny e-mail se do appky nikdy nedostane dvakrat).
 *  - Tabulka uz NEUKLADA text e-mailu. Posledni sloupec = ID zpravy.
 *  - Po Potvrdit / Zamitnout v appce smaze casovac "cleanupTraces"
 *    (kazdych 15 min) e-mail TRVALE z Gmailu, radek z tabulky a navrh
 *    z databaze.
 *  - Pojistka 7 dni: vse starsi nez 7 dni se smaze, i kdyz to nikdo
 *    nepotvrdil. Zapne se AZ po prvnim rucnim spusteni "smazatStaraData".
 *  - Skript kazdych 5 minut zapise "jsem nazivu" (settings/scriptStatus).
 *    Kdyz to appka dlouho nevidi, ukaze varovani.
 *  - Trvale mazani e-mailu potrebuje sluzbu "Gmail API":
 *    v editoru vlevo "Sluzby" (+) -> Gmail API -> Pridat.
 *
 * ============================================================================
 * ZMENY VERZE 4.1 (22.7.2026) - OPRAVA SPATNE NACITANYCH POCTU PALET
 * ============================================================================
 * Nalezene a opravene chyby (kazda z nich zpusobovala spatny pocet palet):
 *
 *  1) "5 ks palet" / "5 kusu palet" se NEPOCITALO VUBEC (vyslo 0).
 *     Mezi cislem a slovem "palet" bylo slovo "ks", ktere stary regex neznal.
 *     -> Nove je mezi cislem a jednotkou povolena vypln: "ks", "kusu", "x"
 *        a bezna pridavna jmena ("2 cele palety", "3 standardni palety").
 *
 *  2) "Zdravim, ..." na zacatku e-mailu USEKLO CELE TELO zpravy (=> 0 palet).
 *     Funkce getMainBody() brala "^zdravi" jako zacatek podpisu.
 *     -> Pozdrav uz se nebere jako podpis a navic plati pojistka: kdyz by
 *        orezani odstranilo vsechny zminky o jednotkach, orez se zrusi.
 *
 *  3) E-mail, ktery obsahoval JEN souhrn ("Celkem 12 palet" nebo
 *     "Zitra prosim svoz 8 palet:"), vysel jako 0 - souhrnne radky se
 *     zahazovaly bez nahrady.
 *     -> Nove: nejdriv se scita rozpis; kdyz rozpis nic nenajde, pouzije se
 *        souhrn. Kdyz existuje oboji a NESEDI to, navrh se posle do appky
 *        s priznakem "ke kontrole" (needsReview).
 *
 *  4) Zkratky se chytaly i uprostred slov: "2 spojky" -> FP 2 (kvuli "SP"),
 *     "3 hpl" -> KH 3 (kvuli "HP").
 *     -> Za zkratkou (FP, SP, KH, HP, PK, PKS, PCS, EUR) uz nesmi nasledovat
 *        pismeno.
 *
 *  5) "paletka" / "male palety" se pocitaly jako FP (cela paleta), protoze
 *     vzor pro FP ("palet...") byl v alternaci PRED vzory pro pulpaletu.
 *     -> Poradi je nyni KH -> PK -> FP a "paletka"/"mala paleta" = KH.
 *
 *  6) Rozmery a hmotnosti braly cisla: "paleta 120x80" mohlo pridat 80 kusu.
 *     -> Cislo, pred kterym je "cislo x", se ignoruje; ignoruji se i desetinna
 *        mista, ceny (Kc/EUR na radku s cenou) a nesmyslne velka cisla (>200).
 *
 *  7) Citovana historie e-mailu (odpovedi "Dne ... napsal:", radky s ">",
 *     "From:/Od:", "-----Original Message-----") se pocitala ZNOVU - objednavka
 *     tak vysla dvakrat.
 *     -> Citovana cast se ted odstranuje.
 *
 *  8) stripInjectedHeader() mazal radky Power Automate jen 1x (chybel priznak
 *     "g"), takze pri vice vyskytech se cislo z predmetu pricetlo navic.
 *
 * ============================================================================
 * ZMENA 22.7.2026 (odpoledne) - CO SE NEPOCITA
 * ============================================================================
 *  - DOVOZ prazdnych palet ("bylo by mozne objednat 80 palet na patek
 *    24.7.2026?") se do appky vubec neposila. V tabulce dostane stav
 *    "DOVOZ PALET - nepocitano". Viz DELIVERY_INTENT.
 *    Pojistka: kdyz je v textu slovo pro svoz (svoz/odvoz/vyzvednout/...),
 *    ma prednost - jinak by "Objednavam svoz 5 palet" spadlo mezi dovozy.
 *  - Kdyz za poctem nasleduje DATUM ("80 palet na patek 24.7.2026"), jde o
 *    objednavku na jiny den. Mnozstvi se nepocita a do appky jde navrh s
 *    nulami a vyzvou ke kontrole. Viz hasDateAfterCount().
 *
 * Rozpoznavane varianty jednotek (dle zadani + historie):
 *   FP  = paleta, palety, palet, paletove misto, paletovych mist, standardni
 *         paleta, cela paleta, EUR, EURO, europaleta, EPAL, FP, SP
 *   KH  = KH, HP, pul palety, pulpaleta, polopaleta, 1/2 palety, ½ palety,
 *         mala paletka, paletka, mala paleta
 *         Pulpaleta BEZ poctu ("½ palety", "1/2 palety", "pulpaleta") = 1 kus.
 *         "1 a ½ palety" = 1 cela paleta + 1 pulpaleta.
 *         Stejne tak "2 a 1/2 palety", "3 a pul palety", "1,5 palety".
 *   PK  = balik, baliky, big box, bigbox, box, karton, krabice, vozik, PK,
 *         PKS, PCS
 */

// ==== KONFIGURACE ====
var SHEET_ID = '1D1uE8Zs9_1l1joGrfpXaeG-DDHPG4C23MTp-Kj6dvLs';
var LABEL_NAME = 'GEIS-SVOZY';            // stitek, ktery aplikuje Gmail filtr na preposlanou objednavku
var LABEL_DONE = 'GEIS-SVOZY/Zpracovano'; // interni stitek - oznacuje uz zapsane emaily (brani duplicitam)
var HEADERS = ['Datum/Cas', 'Zakaznik', 'FP', 'KH', 'PKS', 'JINE', 'Email', 'Stav', 'ID zpravy'];
var MSG_ID_COL = 9; // sloupec I = ID zpravy v Gmailu (podle nej se maze radek)
var MAX_THREADS_PER_BEH = 50;

// ==== FAZE 2: zapis navrhu objednavky do dispecerske PWA (Firestore) ====
var FIREBASE_PROJECT_ID = 'geis---svozy'; // z firebaseConfig v index.html appky
// Verejny identifikator Firebase projektu (stejny jako v index.html). NENI to
// heslo - pristup k datum hlidaji pravidla Firestore.
var FIREBASE_API_KEY = 'AIzaSyDFYGCL-G3cd-nd5OkqOgc5laK-MsYACVk';
var PENDING_IMPORTS_COLLECTION = 'pendingImports';

// ==== VERZE 5.0: mazani stop ====
var RETENTION_DAYS = 7;               // pojistka: starsi data se smazou vzdy
var HEARTBEAT_EVERY_MIN = 5;          // jak casto skript hlasi "jsem nazivu"

// Nejvyssi rozumny pocet kusu v jedne polozce. Vetsi cislo = skoro jiste
// cena, PSC, telefon nebo cislo objednavky -> nepocita se (a e-mail se
// oznaci "ke kontrole").
var MAX_REASONABLE_COUNT = 500;

/**
 * Spustit RUCNE JEDNOU - pripravi hlavicku tabulky.
 */
function setupSheet() {
  var ss = SpreadsheetApp.openById(SHEET_ID);
  var sheet = ss.getSheets()[0];
  sheet.clear();
  sheet.appendRow(HEADERS);
  sheet.setFrozenRows(1);
  var headerRange = sheet.getRange(1, 1, 1, HEADERS.length);
  headerRange.setFontWeight('bold').setBackground('#cc3a21').setFontColor('#ffffff');
  sheet.autoResizeColumns(1, HEADERS.length);
  ensureDoneLabel();
}

/**
 * Spustit RUCNE JEDNOU - zalozi casovac na 1 minutu.
 */
function createTimeTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var h = t.getHandlerFunction();
    if (h === 'processSvozEmails' || h === 'cleanupTraces') {
      ScriptApp.deleteTrigger(t);
    }
  });
  ScriptApp.newTrigger('processSvozEmails').timeBased().everyMinutes(1).create();
  // Uklid stop bezi zvlast a jen kazdych 15 minut - bezplatny ucet ma limit
  // 90 minut behu casovacu denne a objednavky maji prednost.
  ScriptApp.newTrigger('cleanupTraces').timeBased().everyMinutes(15).create();
}

/**
 * Hlavni funkce - spousti se automaticky kazdou minutu.
 */
function processSvozEmails() {
  var ss = SpreadsheetApp.openById(SHEET_ID);
  var sheet = ss.getSheets()[0];
  if (sheet.getLastRow() === 0) setupSheet();
  ensureIdHeader(sheet);

  // "Jsem nazivu" pro appku (nejvys jednou za 5 minut, sam si to hlida).
  writeHeartbeat();

  ensureDoneLabel();
  var doneLabel = GmailApp.getUserLabelByName(LABEL_DONE);

  var query = 'label:"' + LABEL_NAME + '" -label:"' + LABEL_DONE + '"';
  var threads = GmailApp.search(query, 0, MAX_THREADS_PER_BEH);
  if (threads.length === 0) return;

  var rows = [];

  threads.forEach(function (thread) {
    // VERZE 5.0: kdyz se navrh nepodari zapsat do appky (vypadek, spatne
    // prihlaseni), vlakno se NEOZNACI jako zpracovane a zkusi se znovu za
    // minutu. Diky ID zpravy jako ID dokumentu nevznikne duplicita.
    var threadRows = [];
    var threadOk = true;
    thread.getMessages().forEach(function (msg) {
      var body = msg.getPlainBody() || '';

      // 1) odstranit citovanou historii (odpovedi/preposlani) - jinak by se
      //    stejna objednavka spocitala dvakrat
      var noQuotes = stripQuotedHistory(body);
      // 2) odriznout podpis
      var mainText = getMainBody(noQuotes);
      // 3) odstranit radky, ktere do tela vklada Power Automate
      var bodyOnlyText = stripInjectedHeader(mainText);

      var result = parseOrder(bodyOnlyText);
      var counts = result.counts;
      var sender = extractSender(mainText, msg);
      var snippet = mainText.substring(0, 220).replace(/\s+/g, ' ').trim();

      // Stav pro tabulku
      var stav;
      if (result.intent === 'DELIVERY') {
        stav = 'DOVOZ PALET - nepocitano';
      } else if (result.hasDate) {
        stav = 'Datum v textu (jiny den) - zkontrolovat';
      } else if (counts.FP + counts.KH + counts.PKS + counts.JINE > 0) {
        stav = result.needsReview ? 'Zkontrolovat' : 'OK';
      } else {
        stav = 'Zkontrolovat';
      }

      // Do tabulky zapisujeme puvodni rozpoznane pocty (i u dovozu/data),
      // aby zustala stopa - do appky uz se ale neposilaji.
      // VERZE 5.0: misto textu e-mailu se uklada jen ID zpravy.
      var msgId = msg.getId();
      threadRows.push([
        msg.getDate(),
        sender.name,
        result.rawCounts.FP,
        result.rawCounts.KH,
        result.rawCounts.PKS,
        result.rawCounts.JINE,
        sender.email,
        stav,
        msgId
      ]);

      // Faze 2: posli navrh objednavky i do dispecerske appky.
      var dateStr = Utilities.formatDate(msg.getDate(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
      var bodyFull = bodyOnlyText.substring(0, 1500).trim();

      if (result.intent === 'DELIVERY') {
        // Objednavka DOVOZU prazdnych palet - se svozem nema nic spolecneho,
        // do dispecerske appky se vubec neposila.
        return;
      }

      if (counts.FP + counts.KH + counts.PKS > 0) {
        if (!pushPendingImport(counts, sender, dateStr, snippet, bodyFull, result.needsReview, msgId)) threadOk = false;
      } else if (UNIT_MENTION.test(bodyOnlyText)) {
        // Bud se nepodarilo spocitat pocet, nebo je za poctem datum (jiny den).
        // Posleme navrh s nulami a vyzvou ke kontrole, at dispecer nic nepropasne.
        if (!pushPendingImport(counts, sender, dateStr, snippet, bodyFull, true, msgId)) threadOk = false;
      }
    });
    if (threadOk) {
      Array.prototype.push.apply(rows, threadRows);
      thread.addLabel(doneLabel);
    }
  });

  if (rows.length > 0) {
    sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, HEADERS.length).setValues(rows);
  }
}

function ensureDoneLabel() {
  if (!GmailApp.getUserLabelByName(LABEL_DONE)) {
    GmailApp.createLabel(LABEL_DONE);
  }
}

// ===========================================================================
//  CISTENI TEXTU
// ===========================================================================

/**
 * OPRAVA c.7: odstrani citovanou historii e-mailu (odpoved / preposlani).
 * Bez toho se objednavka v odpovedi spocitala dvakrat.
 */
var QUOTE_START = new RegExp(
  '^\\s*(?:>' +
  '|-{2,}\\s*(?:Original Message|P[uů]vodn[ií] zpr[áa]va|P[řr]eposlan[áa] zpr[áa]va|Forwarded message)' +
  '|_{5,}' +
  '|Dne .{0,60}napsal' +
  '|On .{0,60}wrote:' +
  '|From:\\s' +
  '|Od:\\s' +
  '|Sent:\\s' +
  '|Odesl[áa]no:\\s' +
  '|To:\\s' +
  '|Komu:\\s' +
  ')', 'i');

function stripQuotedHistory(text) {
  var lines = String(text || '').split(/\r?\n/);
  var out = [];
  for (var i = 0; i < lines.length; i++) {
    if (QUOTE_START.test(lines[i])) break;
    out.push(lines[i]);
  }
  var result = out.join('\n').trim();
  // Pojistka: kdyby orez odstranil uplne vsechno podstatne, vratime original.
  if (!result || (!UNIT_MENTION.test(result) && UNIT_MENTION.test(text))) return String(text || '');
  return result;
}

/**
 * Orizne text emailu na "hlavni zpravu" - snazi se useknout podpis.
 *
 * OPRAVA c.2: "Zdravim" (pozdrav na ZACATKU) uz se nepovazuje za podpis.
 * Navic plati pojistka: kdyz by orez odstranil vsechny zminky o jednotkach,
 * orez se zrusi a pouzije se puvodni text.
 */
function getMainBody(text) {
  var cutoffLine = /\+420|\btel[:.]|\bgsm[:.]|\bmob[:.]|www\.|spol\.?\s*s\s*r\.?\s*o\.?|\bs\.\s?r\.\s?o\.?\b|\ba\.\s?s\.?\b|^s pozdravem|^s p[řr][áa]telsk[yý]m pozdravem|^d[ěe]kuji a p[řr]eji|^hezk[yý] (?:den|ve[čc]er)|^--\s*$|^_{3,}|^#{3,}/i;
  var lines = String(text || '').split(/\r?\n/);
  var out = [];
  for (var i = 0; i < lines.length; i++) {
    if (cutoffLine.test(lines[i].trim())) break;
    out.push(lines[i]);
  }
  var result = out.join('\n').trim();
  if (!result || (!UNIT_MENTION.test(result) && UNIT_MENTION.test(text))) return String(text || '').trim();
  return result;
}

/**
 * Odstrani radky "Puvodni odesilatel: ..." a "Predmet: ...", ktere do textu
 * vklada Power Automate.
 * OPRAVA c.8: doplnen priznak "g" - drive se odstranil jen prvni vyskyt.
 */
function stripInjectedHeader(text) {
  return String(text || '')
    .replace(/^P[ůu]vodn[íi]\s*odes[íi]latel:.*$/gim, '')
    .replace(/^P[řr]edm[ěe]t:.*$/gim, '')
    .replace(/^Subject:.*$/gim, '')
    .trim();
}

// Souhrnne slovo NA ZACATKU radku ("Celkem 27 palet", "Dohromady ...").
var SUMMARY_WORDS = /^(celk|dohromady|[úu]hrnem|sou[čc]et|suma\b)/i;

/** Je radek souhrnny? (konci dvojteckou nebo zacina souhrnnym slovem) */
function isSummaryLine(line) {
  var t = String(line || '').trim();
  if (!t) return false;
  if (/:\s*$/.test(t)) return true;
  if (SUMMARY_WORDS.test(t)) return true;
  return false;
}

/** Vrati jen radky ROZPISU (bez souhrnu). */
function detailLines(text) {
  return String(text || '').split(/\r?\n/).filter(function (l) { return !isSummaryLine(l); }).join('\n');
}

/** Vrati jen SOUHRNNE radky. */
function summaryLines(text) {
  return String(text || '').split(/\r?\n/).filter(isSummaryLine).join('\n');
}

// ===========================================================================
//  SLOVNIK JEDNOTEK
// ===========================================================================

// Trida "pismeno" - ASCII i ceska diakritika.
var LETTER = 'A-Za-zÀ-ž';
var L = '[' + LETTER + ']';   // jedno pismeno
var LS = L + '*';             // libovolna koncovka slova (skloneni)

// Za zkratkou nesmi nasledovat pismeno (OPRAVA c.4: "2 spojky" uz neni FP 2).
var NOL = '(?![' + LETTER + '])';

// POZOR NA PORADI: KH -> PK -> FP (OPRAVA c.5).
// V alternaci vyhrava prvni vyhovujici varianta, takze "paletka" musi byt
// vyzkousena driv nez obecne "palet...".
var KH_WORDS = [
  'KH' + NOL,
  'HP' + NOL,
  'polopalet' + LS,
  'p[uů]l[ \\t-]*palet' + LS,
  'p[uů]lka[ \\t]+palet' + LS,
  '½[ \\t-]*palet' + LS,
  '1/2[ \\t-]*palet' + LS,
  'mal' + LS + '[ \\t]+palet' + LS,
  'paletk' + LS
].join('|');

var PK_WORDS = [
  'PKS' + NOL,
  'PCS' + NOL,
  'PK' + NOL,
  'bal[íi]k' + LS,
  'big[ \\t-]*box' + LS,
  'bigbox' + LS,
  'karton' + LS,
  'krabic' + LS,
  'voz[íi]k' + LS,
  'box' + LS
].join('|');

var FP_WORDS = [
  'FP' + NOL,
  'SP' + NOL,
  'EPAL' + NOL,
  'europalet' + LS,
  'euro[ \\t-]*palet' + LS,
  'EURO' + NOL,
  'EUR' + NOL,
  'palet' + LS
].join('|');

var KEYWORD_PATTERN = KH_WORDS + '|' + PK_WORDS + '|' + FP_WORDS;

// Pulpaleta zapsana BEZ poctu ("½ palety", "1/2 palety", "pulpaleta",
// "polopaleta"). Nekteri zakaznici takhle objednavaji bezne: "1 a ½ palety".
// Kdyz pred tim neni zadne cislo, pocita se jako 1 kus - viz vetev D.
var HALF_ALONE = [
  '(?:½|1/2)[ \\t-]*palet' + LS,
  'p[uů]l[ \\t-]*palet' + LS,
  'polopalet' + LS
].join('|');

// ===========================================================================
//  DRUH POPTAVKY: SVOZ (bereme) x DOVOZ prazdnych palet (nebereme)
// ===========================================================================
// Zakaznik obcas misto svozu objednava DODANI prazdnych palet, napr.:
//   "bylo by mozne objednat 80 palet na patek 24.7.2026?"
// To NENI svoz - do dispecerske appky se takovy e-mail vubec neposila,
// do tabulky se zapise se stavem "DOVOZ - nepocitano".
//
// POZOR: samotne slovo "objednat/objednavam" nestaci - vetsina bezneho
// svozu zacina "Objednavam svoz 5 palet". Proto plati:
//   je-li v textu slovo pro SVOZ, ma prednost a e-mail se zpracuje normalne.
var PICKUP_INTENT = /svoz|sv[ée]zt|odvoz|odv[ée]zt|k odvozu|vyzvedn|nalo[žz]|nakl[áa]dk|st[áa][ňn]|p[řr]ista[vw]/i;

var DELIVERY_INTENT = /dov[oe]z|dov[ée][zs]t|dodat|dod[áa]n[íi]|dodej|dodejte|p[řr]iv[ée][zs]t|p[řr]ivezte|objednat|objedn[áa]n[íi]|nakoupit|n[áa]kup|koupit|pr[áa]zdn\w*[ \t]+palet|pot[řr]ebujeme[ \t]+palet|popt[áa]vk/i;

/** 'PICKUP' = svoz (zpracovat), 'DELIVERY' = dovoz palet (nepocitat), 'UNKNOWN' */
function detectIntent(text) {
  var t = String(text || '');
  if (PICKUP_INTENT.test(t)) return 'PICKUP';
  if (DELIVERY_INTENT.test(t)) return 'DELIVERY';
  return 'UNKNOWN';
}

// ---------------------------------------------------------------------------
// DATUM ZA POCTEM - "80 palet na patek 24.7.2026"
// Kdyz za poctem nasleduje konkretni datum, jde skoro vzdy o objednavku na
// JINY DEN (nebo o dovoz palet), ne o dnesni svoz. Takovy e-mail se nepocita -
// posle se do appky s nulami a vyzvou ke kontrole, at ho dispecer nepropasne.
// ---------------------------------------------------------------------------
var MONTH_WORDS = 'ledna|[úu]nora|b[řr]ezna|dubna|kv[ěe]tna|[čc]ervna|[čc]ervence|srpna|z[áa][řr][íi]|[řr][íi]jna|listopadu|prosince';

/**
 * Najde datum v useknutem textu (do 40 znaku za poctem, na stejnem radku).
 *
 * ZAMERNE jsou uznavane jen tvary, ktere se od jineho cisla nedaji splest:
 *   "24.7."  "24.07.2026"  "24. 7. 2026"   (dve tecky - ceske datum)
 *   "24/7/2026"                            (lomitka VZDY s rokem)
 *   "24. cervence"                         (mesic slovem)
 * Naopak se ZA DATUM NEPOVAZUJE "1.2 t" (hmotnost) ani "1/2 palety"
 * (pulpaleta) - proto ta prisnost.
 */
function startsWithDate(tail) {
  var head = String(tail || '').split('\n')[0].substring(0, 40);

  // 24.7. / 24.07.2026 / 24. 7. 2026  (nutne OBE tecky)
  var re = /(?<!\d)(\d{1,2})\s*\.\s*(\d{1,2})\s*\./g;
  var m;
  while ((m = re.exec(head)) !== null) {
    if (isDayMonth(m[1], m[2])) return true;
  }
  // 24/7/2026 (lomitka jen s rokem)
  var re2 = /(?<!\d)(\d{1,2})\s*\/\s*(\d{1,2})\s*\/\s*\d{2,4}(?!\d)/g;
  while ((m = re2.exec(head)) !== null) {
    if (isDayMonth(m[1], m[2])) return true;
  }
  // 24. cervence
  if (new RegExp('(?<!\\d)\\d{1,2}\\.?\\s*(?:' + MONTH_WORDS + ')', 'i').test(head)) return true;

  return false;
}

function isDayMonth(d, mo) {
  d = parseInt(d, 10); mo = parseInt(mo, 10);
  return d >= 1 && d <= 31 && mo >= 1 && mo <= 12;
}

/** Je za nekterym spocitanym mnozstvim datum? */
function hasDateAfterCount(text) {
  var t = String(text || '');
  var re = buildCountRegex();
  var m;
  while ((m = re.exec(t)) !== null) {
    if (startsWithDate(t.substring(re.lastIndex, re.lastIndex + 60))) return true;
    if (m.index === re.lastIndex) re.lastIndex++;
  }
  return false;
}

// Slova, ktera se NIKDY nepocitaji do JINE (hmotnost, mena, rozmer).
var GENERIC_EXCLUDE = 'kg|kgs|g|t|tun' + LS + '|kc|kč|czk|eur|cm|mm|m|ks|hod|min';

// "Zminka o jednotce" - pouziva se, kdyz se nepodarilo spocitat zadny pocet.
var UNIT_MENTION = /palet|paletk|polopalet|bal[íi]k|krabic|karton|big\s*box|bigbox|voz[íi]k|\bbox\b|\bFP\b|\bKH\b|\bPKS?\b|\bHP\b/i;

// Vypln mezi cislem a jednotkou (OPRAVA c.1): "5 ks palet", "3 kusy palet",
// "2 x paleta", "2 cele palety", "3 standardni palety".
var FILLER_ADJ = '(?:cel|standardn|std|nov|pln|velk|pr[áa]zdn|d[řr]ev[ěe]n|klasick|b[ěe][žz]n|kompletn|norm[áa]ln|obsazen)' + LS;
var FILLER = '(?:[ \\t]*[xX×][ \\t]*|[ \\t]+)?' +          // "2x", "2 x"
             '(?:(?:ks|kus' + LS + '|kus[uů])[ \\t\\.]+)?' + // "5 ks ", "5 kusu "
             '(?:' + FILLER_ADJ + '[ \\t]+){0,2}?';          // "cele ", "standardni " (line = radeji nic)

// Ceske cislovky psane slovem.
var NUM_WORD_MAP = {
  'jedna': 1, 'jeden': 1, 'jednu': 1, 'jedno': 1, 'jednoho': 1, 'jednomu': 1, 'jedne': 1, 'jedné': 1,
  'dva': 2, 'dve': 2, 'dvě': 2, 'dvou': 2, 'dvema': 2, 'dvěma': 2,
  'tri': 3, 'tři': 3, 'trech': 3, 'třech': 3, 'trema': 3, 'třemi': 3,
  'ctyri': 4, 'čtyři': 4, 'ctyrmi': 4, 'čtyřmi': 4, 'ctyr': 4, 'čtyř': 4,
  'pet': 5, 'pět': 5, 'peti': 5, 'pěti': 5,
  'sest': 6, 'šest': 6, 'sesti': 6, 'šesti': 6,
  'sedm': 7, 'sedmi': 7,
  'osm': 8, 'osmi': 8,
  'devet': 9, 'devět': 9, 'deviti': 9, 'devíti': 9,
  'deset': 10, 'deseti': 10,
  'jedenact': 11, 'jedenáct': 11,
  'dvanact': 12, 'dvanáct': 12,
  'trinact': 13, 'třináct': 13,
  'ctrnact': 14, 'čtrnáct': 14,
  'patnact': 15, 'patnáct': 15,
  'sestnact': 16, 'šestnáct': 16,
  'sedmnact': 17, 'sedmnáct': 17,
  'osmnact': 18, 'osmnáct': 18,
  'devatenact': 19, 'devatenáct': 19,
  'dvacet': 20, 'dvaceti': 20,
  'tricet': 30, 'třicet': 30,
  'ctyricet': 40, 'čtyřicet': 40,
  'padesat': 50, 'padesát': 50
};
// Delsi cislovky zkousime driv ("dvacet" pred "dva").
var NUM_WORD_PATTERN = Object.keys(NUM_WORD_MAP).sort(function (a, b) { return b.length - a.length; }).join('|');

// Cislo = cislice NEBO cislovka slovem.
// OPRAVA c.6: pred cislicí nesmi byt "cislo x" (rozmer 120x80) ani desetinna
// carka/tecka (1,5) ani dalsi cislice.
var NUM = '(' +
  // Rozmer poznam podle toho, ze za "x" nasleduji aspon DVE cislice (120x80,
  // 60x40). Diky tomu se "2 x 1/2 palety" porad pocita spravne jako 2 kusy.
  '(?<![0-9][ \\t]*[xX×][ \\t]*)(?<![0-9][.,])(?<![0-9])\\d+(?![.,]?\\d)(?![ \\t]*[xX×][ \\t]*[0-9]{2,})' +
  '|' +
  '(?<![' + LETTER + '0-9])(?:' + NUM_WORD_PATTERN + ')(?![' + LETTER + '0-9])' +
  ')';

// ===========================================================================
//  PARSER
// ===========================================================================

function buildCountRegex() {
  return new RegExp(
    // A) cislo -> jednotka:  "25FP", "5x paleta", "5 ks palet", "2 cele palety"
    NUM + FILLER + '(' + KEYWORD_PATTERN + ')' +
    '|' +
    // B) jednotka -> cislo (jen s jasnym oddelovacem): "HP - 2", "Palety: 14", "paleta 2 ks"
    '(' + KEYWORD_PATTERN + ')[ \\t]*(?:[-–:=][ \\t]*(\\d+)|(\\d+)[ \\t]*ks\\b|[xX×][ \\t]*(\\d+))' +
    '|' +
    // D) pulpaleta BEZ poctu ("½ palety", "1/2 palety", "pulpaleta") = 1 kus.
    //    Az za vetvemi A a B, takze "5 ks pulpalet" i "Pulpalety: 6" maji prednost.
    '(' + HALF_ALONE + ')' +
    '|' +
    // C) JINE - cokoliv dalsiho s cislem pred textem (krome hmotnosti/meny/rozmeru)
    NUM + '[ \\t]*[xX×]?[ \\t]*(?!(?:' + GENERIC_EXCLUDE + ')(?![' + LETTER + ']))([' + LETTER + ']{3,})',
    'gi'
  );
}

/**
 * Uprava textu PRED pocitanim - prepise zapisy, ktere by jinak vysly spatne.
 *
 * 1) "1 a ½ palety"  ->  "1 palet, 1 pul palet"   (= 1 cela + 1 pulpaleta)
 *    Takhle objednavaji nekteri zakaznici. Bez toho by cislo pred "a" propadlo.
 * 2) "1,5 palety" / "1.5 palety" -> stejny prepis (jedna a pul palety)
 */
function normalizeText(text) {
  var t = String(text || '');
  var NUM_BARE = '(\\d+|' + NUM_WORD_PATTERN + ')';

  // "1 a ½ palety", "2 a 1/2 palety", "3 a pul palety"
  t = t.replace(
    new RegExp(NUM_BARE + '[ \\t]+a[ \\t]+(?:½|1/2|p[uů]l)[ \\t-]*(palet' + LS + ')', 'gi'),
    '$1 $2, 1 půl palety'
  );

  // "1,5 palety" / "1.5 palety"
  t = t.replace(
    new RegExp('(\\d+)[.,]5[ \\t]*(palet' + LS + ')', 'gi'),
    '$1 $2, 1 půl palety'
  );

  return t;
}

function toNumber(raw) {
  if (raw === undefined || raw === null) return 0;
  var s = String(raw);
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  return NUM_WORD_MAP[s.toLowerCase()] || 0;
}

/** Je na radku cenovy kontext? Pak "EUR" neznamena paletu, ale menu. */
function isPriceContext(text, index) {
  var start = text.lastIndexOf('\n', index) + 1;
  var end = text.indexOf('\n', index);
  var line = text.substring(start, end === -1 ? text.length : end);
  return /cen[ay]|faktur|kč|czk|dph|[úu]hrad|celkem k|cost|price/i.test(line);
}

function classifyKeyword(word) {
  var w = String(word || '').toLowerCase();
  // KH (polovicni paleta)
  if (/^kh/.test(w)) return 'KH';
  if (/^hp/.test(w)) return 'KH';
  if (/^polopalet/.test(w)) return 'KH';
  if (/^p[uů]l/.test(w)) return 'KH';
  if (/^½/.test(w)) return 'KH';
  if (/^1\/2/.test(w)) return 'KH';
  if (/^paletk/.test(w)) return 'KH';
  if (/^mal/.test(w)) return 'KH';
  // PK (baliky, boxy, voziky)
  if (/^pks/.test(w) || /^pcs/.test(w) || /^pk$/.test(w)) return 'PKS';
  if (/^bal[íi]k/.test(w)) return 'PKS';
  if (/^big\s*-?\s*box/.test(w) || /^bigbox/.test(w) || /^box/.test(w)) return 'PKS';
  if (/^karton/.test(w) || /^krabic/.test(w)) return 'PKS';
  if (/^voz[íi]k/.test(w)) return 'PKS';
  // FP (cela paleta)
  if (/^fp/.test(w) || /^sp/.test(w) || /^epal/.test(w)) return 'FP';
  if (/^eur/.test(w)) return 'FP';
  if (/^palet/.test(w)) return 'FP';
  return null;
}

/**
 * Spocita jednotky v zadanem textu.
 * Vraci { counts: {FP,KH,PKS,JINE}, suspicious: bool }
 * suspicious = narazili jsme na cislo, ktere vypada nesmyslne velke (>200)
 */
function countUnits(text) {
  var counts = { FP: 0, KH: 0, PKS: 0, JINE: 0 };
  var suspicious = false;
  if (!text) return { counts: counts, suspicious: false };

  var re = buildCountRegex();
  var m;
  while ((m = re.exec(text)) !== null) {
    var numRaw, word, cat;

    if (m[1] !== undefined) {          // vetev A: cislo -> jednotka
      numRaw = m[1];
      word = m[2];
      cat = classifyKeyword(word);
    } else if (m[3] !== undefined) {   // vetev B: jednotka -> cislo
      word = m[3];
      numRaw = (m[4] !== undefined) ? m[4] : (m[5] !== undefined ? m[5] : m[6]);
      cat = classifyKeyword(word);
    } else if (m[7] !== undefined) {   // vetev D: pulpaleta bez poctu = 1 kus
      word = m[7];
      numRaw = '1';
      cat = classifyKeyword(word);
    } else {                           // vetev C: JINE
      numRaw = m[8];
      word = m[9];
      cat = 'JINE';
    }

    var n = toNumber(numRaw);

    // EUR na radku s cenou = mena, ne paleta.
    if (cat === 'FP' && /^eur/i.test(String(word)) && isPriceContext(text, m.index)) {
      cat = null;
    }

    if (cat && n > MAX_REASONABLE_COUNT) {
      suspicious = true;   // podezrele velke cislo - radeji nepocitat
    } else if (cat && n > 0) {
      counts[cat] += n;
    }

    if (m.index === re.lastIndex) re.lastIndex++; // pojistka proti nekonecne smycce
  }

  return { counts: counts, suspicious: suspicious };
}

function sumUnits(c) { return c.FP + c.KH + c.PKS; }

/**
 * Hlavni vstupni bod parseru.
 *
 * Postup (OPRAVA c.3):
 *   1) spocitej ROZPIS (radky bez souhrnu)  -> detail
 *   2) spocitej SOUHRN (radky "Celkem ...") -> summary
 *   3) kdyz rozpis nic nenasel, pouzij souhrn (jinak by vyslo 0)
 *   4) kdyz existuje oboji a nesedi, pouzij rozpis + priznak "ke kontrole"
 *
 * Dale rozlisuje druh poptavky:
 *   intent = 'DELIVERY' -> dovoz prazdnych palet, do appky se NEPOSILA
 *   hasDate = true      -> za poctem je datum (objednavka na jiny den),
 *                          mnozstvi se NEPOCITA a jde to jen "ke kontrole"
 *
 * Vraci { counts, needsReview, intent, hasDate, rawCounts }
 */
function parseOrder(rawText) {
  var text = normalizeText(rawText);
  var detail = countUnits(detailLines(text));
  var summary = countUnits(summaryLines(text));

  var detailTotal = sumUnits(detail.counts);
  var summaryTotal = sumUnits(summary.counts);

  var counts, needsReview = false;

  if (detailTotal > 0) {
    counts = detail.counts;
    // Souhrn existuje, ale nesouhlasi s rozpisem -> at to dispecer zkontroluje.
    if (summaryTotal > 0 && summaryTotal !== detailTotal) needsReview = true;
  } else if (summaryTotal > 0) {
    counts = summary.counts;
  } else {
    counts = detail.counts; // same nuly
  }

  if (detail.suspicious || summary.suspicious) needsReview = true;

  var intent = detectIntent(text);
  var hasDate = hasDateAfterCount(text);
  var rawCounts = { FP: counts.FP, KH: counts.KH, PKS: counts.PKS, JINE: counts.JINE };

  // Dovoz prazdnych palet nebo datum za poctem (objednavka na jiny den):
  // mnozstvi se NEPOCITA. Puvodni cisla zustavaji v rawCounts pro tabulku.
  if (hasDate || intent === 'DELIVERY') {
    counts = { FP: 0, KH: 0, PKS: 0, JINE: counts.JINE };
    needsReview = true;
  }

  return {
    counts: counts,
    rawCounts: rawCounts,
    needsReview: needsReview,
    intent: intent,
    hasDate: hasDate
  };
}

/** Zpetna kompatibilita - stara funkce vracela jen counts. */
function parseCounts(text) {
  return parseOrder(text).counts;
}

// ===========================================================================
//  ODESILATEL
// ===========================================================================

function extractSender(text, msg) {
  var m = String(text || '').match(/P[ůu]vodn[íi]\s*odes[íi]latel:\s*(.+)/i);
  var raw = m ? m[1] : msg.getFrom();
  var emailMatch = raw.match(/[\w.+-]+@[\w-]+\.[\w.-]+/);
  var email = emailMatch ? emailMatch[0] : '';
  var name = raw.replace(/<.*?>/, '').replace(email, '').replace(/^"|"$/g, '').trim();
  if (!name) name = email;
  return { name: name, email: email };
}

// ===========================================================================
//  ZAPIS DO PWA (Firestore REST API)
// ===========================================================================

function fsStr(v) { return { stringValue: String(v === null || v === undefined ? '' : v) }; }
function fsInt(v) { return { integerValue: String(Math.round(v || 0)) }; }

// ---------------------------------------------------------------------------
//  PRIHLASENI SKRIPTU DO FIREBASE (verze 5.0)
// ---------------------------------------------------------------------------
// Skript se prihlasi jako bezny uzivatel Firebase Authentication (ucet
// "skript", ktery zalozis v konzoli Firebase). Prihlasovaci token plati
// 1 hodinu - drzime ho v cache 50 minut, takze se prihlasuje jen ~1x za hodinu.
function getFirebaseIdToken(forceNew) {
  var cache = CacheService.getScriptCache();
  if (!forceNew) {
    var cached = cache.get('fbIdToken');
    if (cached) return cached;
  }
  var props = PropertiesService.getScriptProperties();
  var email = props.getProperty('FB_SCRIPT_EMAIL');
  var password = props.getProperty('FB_SCRIPT_PASSWORD');
  if (!email || !password) {
    throw new Error('Chybi FB_SCRIPT_EMAIL / FB_SCRIPT_PASSWORD ve Vlastnostech skriptu (Nastaveni projektu).');
  }
  var resp = UrlFetchApp.fetch(
    'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' + FIREBASE_API_KEY,
    {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify({ email: email, password: password, returnSecureToken: true }),
      muteHttpExceptions: true
    });
  if (resp.getResponseCode() !== 200) {
    throw new Error('Prihlaseni skriptu do Firebase selhalo (HTTP ' + resp.getResponseCode() + '): ' + resp.getContentText());
  }
  var token = JSON.parse(resp.getContentText()).idToken;
  cache.put('fbIdToken', token, 50 * 60);
  return token;
}

var FS_BASE = 'https://firestore.googleapis.com/v1/projects/' + FIREBASE_PROJECT_ID + '/databases/(default)/documents';

/**
 * Jeden prihlaseny pozadavek na Firestore REST API.
 * Vraci { code, body }. Pri 401 (prosly token) se jednou prihlasi znovu.
 */
function firestoreRequest(method, path, payload) {
  var doFetch = function (token) {
    var options = {
      method: method,
      headers: { Authorization: 'Bearer ' + token },
      muteHttpExceptions: true
    };
    if (payload !== undefined) {
      options.contentType = 'application/json';
      options.payload = JSON.stringify(payload);
    }
    return UrlFetchApp.fetch(FS_BASE + path, options);
  };
  var resp = doFetch(getFirebaseIdToken(false));
  if (resp.getResponseCode() === 401) resp = doFetch(getFirebaseIdToken(true));
  var text = resp.getContentText();
  var body = null;
  try { body = text ? JSON.parse(text) : null; } catch (e) { body = text; }
  return { code: resp.getResponseCode(), body: body };
}

/**
 * Zalozi dokument. Kdyz je zadane docId, pouzije ho jako ID dokumentu
 * (ID zpravy z Gmailu). Vraci true, kdyz je dokument v databazi
 * (i kdyz uz tam byl z minuleho behu - HTTP 409).
 */
function firestoreCreateDoc(collectionName, fields, docId) {
  var path = '/' + collectionName + (docId ? '?documentId=' + encodeURIComponent(docId) : '');
  var r;
  try {
    r = firestoreRequest('post', path, { fields: fields });
  } catch (e) {
    Logger.log('Firestore zapis selhal: ' + e.message);
    return false;
  }
  if (r.code >= 200 && r.code < 300) return true;
  if (r.code === 409) return true; // uz existuje = stejny e-mail uz v appce je
  Logger.log('Firestore zapis selhal (HTTP ' + r.code + '): ' + JSON.stringify(r.body));
  return false;
}

/** Smaze dokument (napr. pendingImports/abc). 404 = uz neexistuje = OK. */
function firestoreDeleteDoc(collectionName, docId) {
  var r = firestoreRequest('delete', '/' + collectionName + '/' + encodeURIComponent(docId));
  if ((r.code >= 200 && r.code < 300) || r.code === 404) return true;
  Logger.log('Firestore mazani selhalo (HTTP ' + r.code + '): ' + JSON.stringify(r.body));
  return false;
}

/**
 * Najde dokumenty v kolekci podle jedne podminky.
 * op: 'IN', 'LESS_THAN', ... ; value = hodnota ve formatu Firestore REST.
 * Vraci pole { id, fields }.
 */
function firestoreQuery(collectionName, fieldPath, op, value) {
  var r = firestoreRequest('post', ':runQuery', {
    structuredQuery: {
      from: [{ collectionId: collectionName }],
      where: { fieldFilter: { field: { fieldPath: fieldPath }, op: op, value: value } },
      limit: 500
    }
  });
  if (r.code !== 200) {
    throw new Error('Firestore dotaz selhal (HTTP ' + r.code + '): ' + JSON.stringify(r.body));
  }
  return (r.body || []).filter(function (x) { return x.document; }).map(function (x) {
    var name = x.document.name;
    return { id: name.substring(name.lastIndexOf('/') + 1), fields: x.document.fields || {} };
  });
}

function pushPendingImport(counts, sender, dateStr, snippet, bodyFull, needsReview, msgId) {
  var fp = counts.FP;
  var kh = counts.KH;
  var pk = counts.PKS;
  if (!needsReview && fp === 0 && kh === 0 && pk === 0) return true;

  var fields = {
    date: fsStr(dateStr),
    customer: fsStr(sender.name),
    sourceEmail: fsStr(sender.email),
    fp: fsInt(fp),
    kh: fsInt(kh),
    pk: fsInt(pk),
    needsReview: { booleanValue: !!needsReview },
    sourceSnippet: fsStr(snippet),
    sourceBody: fsStr(bodyFull || ''),
    gmailMessageId: fsStr(msgId || ''),
    status: fsStr('new'),
    createdAt: fsStr(new Date().toISOString())
  };
  return firestoreCreateDoc(PENDING_IMPORTS_COLLECTION, fields, msgId);
}

/**
 * "Jsem nazivu" - zapise cas posledniho behu do settings/scriptStatus.
 * Appka podle toho pozna, ze skript bezi. Zapisuje nejvys 1x za 5 minut.
 */
function writeHeartbeat() {
  var cache = CacheService.getScriptCache();
  if (cache.get('heartbeatDone')) return;
  try {
    var r = firestoreRequest('patch', '/settings/scriptStatus', {
      fields: { lastRun: fsStr(new Date().toISOString()), version: fsStr('5.0') }
    });
    if (r.code >= 200 && r.code < 300) {
      cache.put('heartbeatDone', '1', HEARTBEAT_EVERY_MIN * 60);
    } else {
      Logger.log('Heartbeat selhal (HTTP ' + r.code + '): ' + JSON.stringify(r.body));
    }
  } catch (e) {
    Logger.log('Heartbeat selhal: ' + e.message);
  }
}

// ===========================================================================
//  MAZANI STOP (verze 5.0)
// ===========================================================================

/** Kdyz chybi, prepise nadpis posledniho sloupce na "ID zpravy". */
function ensureIdHeader(sheet) {
  var cell = sheet.getRange(1, MSG_ID_COL);
  if (cell.getValue() !== HEADERS[MSG_ID_COL - 1]) cell.setValue(HEADERS[MSG_ID_COL - 1]);
}

/**
 * Trvale smaze zpravy z Gmailu (bez kose). Potrebuje sluzbu "Gmail API"
 * (v editoru: Sluzby -> + -> Gmail API). Maze po 500 kusech.
 */
function deleteEmailsPermanently(msgIds) {
  var ids = (msgIds || []).filter(function (x) { return !!x; });
  for (var i = 0; i < ids.length; i += 500) {
    Gmail.Users.Messages.batchDelete({ ids: ids.slice(i, i + 500) }, 'me');
  }
  return ids.length;
}

/**
 * Smaze z tabulky radky, ktere vyhovi podmince keepRow(row) === false.
 * Cte tabulku jednou a zapise zpet jen ponechane radky (rychle i pro tisice).
 */
function rewriteSheetKeeping(keepRow) {
  var sheet = SpreadsheetApp.openById(SHEET_ID).getSheets()[0];
  var last = sheet.getLastRow();
  if (last < 2) return 0;
  var width = Math.max(sheet.getLastColumn(), HEADERS.length);
  var range = sheet.getRange(2, 1, last - 1, width);
  var data = range.getValues();
  var kept = data.filter(keepRow);
  var removed = data.length - kept.length;
  if (!removed) return 0;
  range.clearContent();
  if (kept.length) sheet.getRange(2, 1, kept.length, width).setValues(kept);
  return removed;
}

function cutoffDate() {
  return new Date(Date.now() - RETENTION_DAYS * 24 * 3600 * 1000);
}

/**
 * CASOVAC KAZDYCH 15 MINUT.
 *  1) Navrhy, ktere dispecer v appce potvrdil nebo zamitl (status
 *     'confirmed' / 'rejected'): smaze e-mail, radek v tabulce a navrh.
 *  2) Pojistka 7 dni (jen kdyz uz probehlo "smazatStaraData").
 */
function cleanupTraces() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return; // predchozi uklid jeste bezi
  try {
    // --- 1) vyrizene navrhy ---
    var resolved = firestoreQuery(PENDING_IMPORTS_COLLECTION, 'status', 'IN', {
      arrayValue: { values: [fsStr('confirmed'), fsStr('rejected')] }
    });
    if (resolved.length) {
      var msgIds = resolved.map(function (d) {
        return (d.fields.gmailMessageId && d.fields.gmailMessageId.stringValue) || '';
      }).filter(function (x) { return !!x; });
      var idSet = {};
      msgIds.forEach(function (id) { idSet[id] = true; });

      // Poradi: nejdriv e-mail a tabulka, navrh az nakonec. Kdyz neco
      // selze, navrh zustane a priste se uklid zopakuje.
      deleteEmailsPermanently(msgIds);
      var rowsRemoved = rewriteSheetKeeping(function (row) { return !idSet[String(row[MSG_ID_COL - 1])]; });
      var docsRemoved = 0;
      resolved.forEach(function (d) { if (firestoreDeleteDoc(PENDING_IMPORTS_COLLECTION, d.id)) docsRemoved++; });
      Logger.log('Uklid vyrizenych: e-mailu ' + msgIds.length + ', radku ' + rowsRemoved + ', navrhu ' + docsRemoved);
    }

    // --- 2) pojistka 7 dni ---
    if (PropertiesService.getScriptProperties().getProperty('RETENTION_ENABLED') === '1') {
      var res = deleteOlderThanRetention();
      if (res.emails || res.rows || res.docs) {
        Logger.log('Pojistka ' + RETENTION_DAYS + ' dni: e-mailu ' + res.emails + ', radku ' + res.rows + ', navrhu ' + res.docs);
      }
    }
  } finally {
    lock.releaseLock();
  }
}

/** Najde ID vsech zprav se stitkem GEIS-SVOZY starsich nez 7 dni. */
function findOldMessageIds() {
  var ids = [];
  var pageToken;
  do {
    var resp = Gmail.Users.Messages.list('me', {
      q: 'label:' + LABEL_NAME + ' older_than:' + RETENTION_DAYS + 'd',
      maxResults: 500,
      pageToken: pageToken
    });
    (resp.messages || []).forEach(function (m) { ids.push(m.id); });
    pageToken = resp.nextPageToken;
  } while (pageToken);
  return ids;
}

function deleteOlderThanRetention() {
  var cutoff = cutoffDate();
  var emails = deleteEmailsPermanently(findOldMessageIds());
  var rows = rewriteSheetKeeping(function (row) {
    var d = row[0];
    return !(d instanceof Date) || d >= cutoff;
  });
  var old = firestoreQuery(PENDING_IMPORTS_COLLECTION, 'createdAt', 'LESS_THAN', fsStr(cutoff.toISOString()));
  var docs = 0;
  old.forEach(function (d) { if (firestoreDeleteDoc(PENDING_IMPORTS_COLLECTION, d.id)) docs++; });
  return { emails: emails, rows: rows, docs: docs };
}

/**
 * SPUSTIT RUCNE - jen ukaze, kolik starych dat by se smazalo. Nic nemaze.
 */
function nahledStarychDat() {
  var cutoff = cutoffDate();
  var emails = findOldMessageIds().length;
  var sheet = SpreadsheetApp.openById(SHEET_ID).getSheets()[0];
  var last = sheet.getLastRow();
  var rows = 0;
  if (last >= 2) {
    rows = sheet.getRange(2, 1, last - 1, 1).getValues().filter(function (r) {
      return r[0] instanceof Date && r[0] < cutoff;
    }).length;
  }
  var docs = firestoreQuery(PENDING_IMPORTS_COLLECTION, 'createdAt', 'LESS_THAN', fsStr(cutoff.toISOString())).length;
  Logger.log('Starsi nez ' + RETENTION_DAYS + ' dni (pred ' + cutoff.toLocaleString() + '):');
  Logger.log('  e-mailu v Gmailu:      ' + emails);
  Logger.log('  radku v tabulce:       ' + rows);
  Logger.log('  navrhu v appce:        ' + docs);
  Logger.log('Nic nebylo smazano. Pro smazani spust "smazatStaraData".');
}

/**
 * SPUSTIT RUCNE JEDNOU - NEVRATNE smaze vsechna data starsi nez 7 dni
 * (e-maily trvale, radky tabulky, navrhy v appce) a zapne automatickou
 * pojistku 7 dni. Pred spustenim si pust "nahledStarychDat".
 * Kdyby to nestihlo vsechno najednou (limit 6 minut), spust znovu.
 */
function smazatStaraData() {
  var res = deleteOlderThanRetention();
  PropertiesService.getScriptProperties().setProperty('RETENTION_ENABLED', '1');
  Logger.log('Smazano: e-mailu ' + res.emails + ', radku ' + res.rows + ', navrhu ' + res.docs);
  Logger.log('Automaticka pojistka ' + RETENTION_DAYS + ' dni je zapnuta.');
}

/**
 * SPUSTIT RUCNE - overi prihlaseni skriptu a zapis do appky.
 * Zalozi testovaci navrh "TEST ZAPIS" (v appce ho pak zamitni).
 */
function testFirestoreWrite() {
  try {
    getFirebaseIdToken(true);
    Logger.log('1) Prihlaseni skriptu: OK');
  } catch (e) {
    Logger.log('1) Prihlaseni skriptu: CHYBA - ' + e.message);
    return;
  }
  var dateStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  var fields = {
    date: fsStr(dateStr),
    customer: fsStr('TEST ZAPIS'),
    sourceEmail: fsStr('test@test.cz'),
    fp: fsInt(1),
    kh: fsInt(0),
    pk: fsInt(0),
    needsReview: { booleanValue: false },
    sourceSnippet: fsStr('Toto je testovaci zapis z Apps Scriptu.'),
    sourceBody: fsStr(''),
    gmailMessageId: fsStr(''),
    status: fsStr('new'),
    createdAt: fsStr(new Date().toISOString())
  };
  var ok = firestoreCreateDoc(PENDING_IMPORTS_COLLECTION, fields);
  Logger.log('2) Zapis navrhu do appky: ' + (ok ? 'OK' : 'CHYBA (viz radek vyse; 403 = pravidla Firestore nepousti ucet skriptu)'));
  CacheService.getScriptCache().remove('heartbeatDone');
  writeHeartbeat();
  Logger.log('3) Heartbeat zapsan (kdyz vyse neni chyba).');
}

// ===========================================================================
//  AUTOMATICKE TESTY PARSERU  ->  spust funkci runParserTests()
// ===========================================================================
/**
 * Projede sadu realnych formulaci z objednavek a zkontroluje vysledky.
 * V logu (Ctrl+Enter) uvidis PASS/FAIL u kazdeho pripadu.
 * Kdyz pridas novou formulaci, pridej sem i novy radek do TESTS.
 */
function runParserTests() {
  var TESTS = [
    // --- zakladni tvary ---
    ['3 palety', { FP: 3, KH: 0, PKS: 0 }],
    ['prosim o svoz 25FP', { FP: 25, KH: 0, PKS: 0 }],
    ['25FP 14KH 6 bigbox', { FP: 25, KH: 14, PKS: 6 }],
    ['8 paletovych mist', { FP: 8, KH: 0, PKS: 0 }],
    ['8 paletových míst', { FP: 8, KH: 0, PKS: 0 }],
    ['2 paletová místa a 1 balík', { FP: 2, KH: 0, PKS: 1 }],

    // --- OPRAVA 1: "ks" mezi cislem a jednotkou ---
    ['5 ks palet', { FP: 5, KH: 0, PKS: 0 }],
    ['12 kusů palet', { FP: 12, KH: 0, PKS: 0 }],
    ['5 ks palet a 2 ks půlpalet', { FP: 5, KH: 2, PKS: 0 }],
    ['2 celé palety', { FP: 2, KH: 0, PKS: 0 }],
    ['3 standardní palety', { FP: 3, KH: 0, PKS: 0 }],
    ['4x paleta', { FP: 4, KH: 0, PKS: 0 }],
    ['4 x paleta', { FP: 4, KH: 0, PKS: 0 }],

    // --- OPRAVA 2: pozdrav na zacatku neusekne telo ---
    ['Zdravím, zítra prosím svoz 6 palet.', { FP: 6, KH: 0, PKS: 0 }, true],
    ['Dobrý den,\nprosím o svoz 4 palet.\nS pozdravem\nJan Novák\n+420 777 111 222', { FP: 4, KH: 0, PKS: 0 }, true],

    // --- OPRAVA 3: souhrn vs. rozpis ---
    ['Celkem 12 palet', { FP: 12, KH: 0, PKS: 0 }],
    ['Zítra prosím svoz 8 palet:', { FP: 8, KH: 0, PKS: 0 }],
    ['Dnes k odvozu minimálně 27 palet:\nCelá paleta: 14\nPůl paleta: 13', { FP: 14, KH: 13, PKS: 0 }],

    // --- OPRAVA 4: zkratky uprostred slova ---
    ['2 spojky a 3 palety', { FP: 3, KH: 0, PKS: 0 }],
    ['1 hpl deska, 2 palety', { FP: 2, KH: 0, PKS: 0 }],

    // --- OPRAVA 5: paletka / mala paleta = KH ---
    ['1 paletka', { FP: 0, KH: 1, PKS: 0 }],
    ['jednu ½ paletku', { FP: 0, KH: 1, PKS: 0 }],
    ['2 malé palety', { FP: 0, KH: 2, PKS: 0 }],
    ['3 polopalety', { FP: 0, KH: 3, PKS: 0 }],
    ['2 půlpalety', { FP: 0, KH: 2, PKS: 0 }],
    ['dvě půl palety', { FP: 0, KH: 2, PKS: 0 }],
    ['HP - 2 ks', { FP: 0, KH: 2, PKS: 0 }],
    ['SP - 2 ks', { FP: 2, KH: 0, PKS: 0 }],

    // --- OPRAVA 6: rozmery, hmotnosti, ceny ---
    ['1 paleta 120x80, 230 kg', { FP: 1, KH: 0, PKS: 0 }],
    ['2 palety o celkové váze 230 kg', { FP: 2, KH: 0, PKS: 0 }],
    ['3 palety, cena 150 EUR', { FP: 3, KH: 0, PKS: 0 }],

    // --- OPRAVA 7: citovana historie se nepocita dvakrat ---
    ['Prosím o svoz 5 palet.\n\nDne 21.7.2026 napsal Jan Novák:\n> Prosím o svoz 5 palet.', { FP: 5, KH: 0, PKS: 0 }, true],

    // --- ceske cislovky ---
    ['pět palet a dvě půlpalety', { FP: 5, KH: 2, PKS: 0 }],
    ['patnáct palet', { FP: 15, KH: 0, PKS: 0 }],

    // --- PK varianty ---
    ['6 vozíků', { FP: 0, KH: 0, PKS: 6 }],
    ['4 big box', { FP: 0, KH: 0, PKS: 4 }],
    ['4 big boxy a 2 kartony', { FP: 0, KH: 0, PKS: 6 }],
    ['3 balíky', { FP: 0, KH: 0, PKS: 3 }],
    ['7 krabic', { FP: 0, KH: 0, PKS: 7 }],

    // --- kombinace / rozpis do radku ---
    ['FP: 10\nKH: 4\nPK: 3', { FP: 10, KH: 4, PKS: 3 }],
    ['Palety: 14\nPůlpalety: 6\nBalíky: 2', { FP: 14, KH: 6, PKS: 2 }],

    // --- realne formulace z objednavek ---
    ['Objednávám svoz na zítra, 3 palety a 1 půlpaletu.', { FP: 3, KH: 1, PKS: 0 }, true],
    ['prosím o svoz 2 EUR palet', { FP: 2, KH: 0, PKS: 0 }],
    ['svoz palet 25FP', { FP: 25, KH: 0, PKS: 0 }],
    ['Dobrý den, dnes 6 paletových míst, děkuji', { FP: 6, KH: 0, PKS: 0 }, true],
    ['volejte 777 111 222, máme 3 palety', { FP: 3, KH: 0, PKS: 0 }],
    ['objednávka č. 123456, 4 palety', { FP: 4, KH: 0, PKS: 0 }],
    ['12 palet po 300 kg', { FP: 12, KH: 0, PKS: 0 }],
    ['10 palet, z toho 2 půlpalety', { FP: 10, KH: 2, PKS: 0 }],
    ['2 EUR palety a 1 malá paletka', { FP: 2, KH: 1, PKS: 0 }],
    ['2 balíky á 30 kg', { FP: 0, KH: 0, PKS: 2 }],
    ['5 PKS', { FP: 0, KH: 0, PKS: 5 }],
    ['3 kartony 60x40', { FP: 0, KH: 0, PKS: 3 }],
    ['paleta - 1', { FP: 1, KH: 0, PKS: 0 }],

    // --- pulpaleta zapsana jako "½" nebo "1/2" ---
    ['dnes u nás máme ke svozu 1 a ½ palety.', { FP: 1, KH: 1, PKS: 0 }, true],
    ['dnes u nás máme ke svozu 1 a 1/2 palety.', { FP: 1, KH: 1, PKS: 0 }, true],
    ['ke svozu 3 a ½ palety', { FP: 3, KH: 1, PKS: 0 }],
    ['ke svozu 2 a půl palety', { FP: 2, KH: 1, PKS: 0 }],
    ['1,5 palety', { FP: 1, KH: 1, PKS: 0 }],
    ['½ palety', { FP: 0, KH: 1, PKS: 0 }],
    ['1/2 palety', { FP: 0, KH: 1, PKS: 0 }],
    ['máme jen půlpaletu', { FP: 0, KH: 1, PKS: 0 }],
    ['bude půlpaleta 120 kg', { FP: 0, KH: 1, PKS: 0 }],
    ['3 palety a půlpaletu', { FP: 3, KH: 1, PKS: 0 }],
    ['2 ks 1/2 palety', { FP: 0, KH: 2, PKS: 0 }],
    ['Půlpalety: 6', { FP: 0, KH: 6, PKS: 0 }],
    ['5 palet a 2 x 1/2 palety', { FP: 5, KH: 2, PKS: 0 }],
    ['1 a ½ palety, 3 balíky', { FP: 1, KH: 1, PKS: 3 }],
    ['půl hodiny počkáme', { FP: 0, KH: 0, PKS: 0 }],

    // --- DOVOZ prazdnych palet = NEPOCITAT ---
    ['Dobrý den,\n\nbylo by možné objednat 80 palet na pátek 24.7.2026?',
      { FP: 0, KH: 0, PKS: 0, intent: 'DELIVERY', hasDate: true }, true],
    ['potřebujeme dovézt 20 prázdných palet', { FP: 0, KH: 0, PKS: 0, intent: 'DELIVERY' }],
    ['prosím o dodání 10 palet', { FP: 0, KH: 0, PKS: 0, intent: 'DELIVERY' }],

    // --- svoz s datem = nepocitat, jen ke kontrole ---
    ['prosím o svoz 5 palet ve čtvrtek 24.7.', { FP: 0, KH: 0, PKS: 0, hasDate: true }],
    ['svoz 8 palet 24. července', { FP: 0, KH: 0, PKS: 0, hasDate: true }],

    // --- ale bezny svoz s "objednavam" se pocitat MUSI ---
    ['Objednávám svoz 5 palet', { FP: 5, KH: 0, PKS: 0, intent: 'PICKUP' }],
    ['Objednáváme odvoz 3 palet a 2 balíků', { FP: 3, KH: 0, PKS: 2, intent: 'PICKUP' }],
    // ...a datum se nesmi splest s hmotnosti ani s pulpaletou
    ['5 palet á 1.2 t', { FP: 5, KH: 0, PKS: 0, hasDate: false }],
    ['2 x 1/2 palety', { FP: 0, KH: 2, PKS: 0, hasDate: false }],

    // --- nic k odvozu ---
    ['Dnes nic nemáme, děkuji.', { FP: 0, KH: 0, PKS: 0 }]
  ];

  var fails = 0;
  TESTS.forEach(function (t) {
    var input = t[0];
    var exp = t[1];
    var fullPipeline = t[2];

    var text = input;
    if (fullPipeline) {
      text = stripInjectedHeader(getMainBody(stripQuotedHistory(input)));
    }
    var res = parseOrder(text);
    var got = res.counts;

    var ok = got.FP === exp.FP && got.KH === exp.KH && got.PKS === exp.PKS;
    if (exp.intent !== undefined && res.intent !== exp.intent) ok = false;
    if (exp.hasDate !== undefined && res.hasDate !== exp.hasDate) ok = false;
    if (!ok) fails++;
    Logger.log((ok ? 'PASS  ' : 'FAIL  ') +
      'FP=' + got.FP + ' KH=' + got.KH + ' PK=' + got.PKS +
      ' [' + res.intent + (res.hasDate ? ',DATUM' : '') + ']' +
      (ok ? '' : '  (ocekavano FP=' + exp.FP + ' KH=' + exp.KH + ' PK=' + exp.PKS +
        (exp.intent !== undefined ? ' intent=' + exp.intent : '') +
        (exp.hasDate !== undefined ? ' datum=' + exp.hasDate : '') + ')') +
      '   | ' + input.replace(/\n/g, ' \\n '));
  });

  Logger.log('---------------------------------------------');
  Logger.log(fails === 0 ? 'VSE OK (' + TESTS.length + ' testu)' : 'CHYB: ' + fails + ' z ' + TESTS.length);
  return fails;
}
