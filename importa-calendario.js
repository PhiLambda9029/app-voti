// =====================================================================
//  importa-calendario.js — legge il PDF del calendario e aggiorna il corso
// =====================================================================
//
//  Tre fasi, ognuna in una funzione separata:
//
//   1. leggiTestoPdf(file)      → con PDF.js estrae i pezzi di testo di ogni
//                                  pagina, con la loro posizione (x, y)
//   2. analizzaCalendario(...)  → ricostruisce le righe della tabella e le
//                                  lezioni; controlla le ore progressive
//   3. unisciCalendario(...)    → crea il nuovo modello del corso: aggiorna
//                                  ore, date e lezioni, ma CONSERVA quello che
//                                  hai sistemato a mano (nomi dei moduli,
//                                  materie non valutate, note, regole)
//
//  Le fasi 2 e 3 sono solo calcoli: non toccano la pagina e si possono
//  collaudare da sole.
// =====================================================================


// ---------------------------------------------------------------------
//  1. Lettura del PDF con PDF.js
// ---------------------------------------------------------------------

// PDF.js è grande (circa 1 MB): lo carico solo quando serve, la prima volta
// che importi un calendario, invece che all'apertura dell'app.
let pdfjsCaricato = null;

async function caricaPdfJs() {
  if (!pdfjsCaricato) {
    pdfjsCaricato = await import("./librerie/pdfjs/pdf.min.js");
    // il "worker" è la parte che decodifica il PDF senza bloccare la pagina
    pdfjsCaricato.GlobalWorkerOptions.workerSrc =
      new URL("librerie/pdfjs/pdf.worker.min.js", location.href).href;
  }
  return pdfjsCaricato;
}

// Restituisce un array di pagine; ogni pagina è un array di { x, y, s }
// (x = distanza dal bordo sinistro, y = distanza dal basso, s = testo)
async function leggiTestoPdf(file) {
  const pdfjs = await caricaPdfJs();
  const documento = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const pagine = [];
  for (let n = 1; n <= documento.numPages; n++) {
    const pagina = await documento.getPage(n);
    const contenuto = await pagina.getTextContent();
    pagine.push(contenuto.items
      .filter(el => el.str.trim() !== "")
      .map(el => ({ x: el.transform[4], y: el.transform[5], s: el.str.trim() })));
  }
  return pagine;
}


// ---------------------------------------------------------------------
//  2. Analisi: dalle posizioni del testo alle lezioni
// ---------------------------------------------------------------------
//
//  Come è fatto il PDF:
//   - ogni riga della tabella inizia con "ITS PRIME" nella prima colonna:
//     quello è il "punto di aggancio" della riga;
//   - un testo lungo (l'argomento) può andare a capo su più righe di testo,
//     un po' sopra e un po' sotto il punto di aggancio: lo assegno alla riga
//     con l'aggancio più vicino in verticale;
//   - le colonne si riconoscono dalla posizione orizzontale, ricavata
//     dall'intestazione della prima pagina (DATA, ORARIO, …).

const RE_DATA = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const RE_ORARIO = /^(\d{1,2})[.:](\d{2})\s*-\s*(\d{1,2})[.:](\d{2})$/;
const RE_UF = /^\d+\.\d+$/;
const RE_INTERO = /^\d+$/;

function analizzaCalendario(pagine) {
  const colonne = trovaColonne(pagine[0] || []);
  if (!colonne) {
    return { ok: false, errore: "Non trovo l'intestazione della tabella (DATA, ORARIO, PROGRESSIVO, ARGOMENTO…). Il formato del PDF potrebbe essere cambiato." };
  }

  // --- ricostruzione delle righe ---
  const righe = [];
  for (const elementi of pagine) {
    const agganci = elementi
      .filter(el => el.x < colonne.inizioData && /^ITS/i.test(el.s))
      .map(el => el.y)
      .sort((a, b) => b - a);                       // dall'alto in basso
    // tolgo eventuali doppioni ("ITS" e "PRIME" separati alla stessa altezza)
    const yRighe = agganci.filter((y, i) => i === 0 || Math.abs(y - agganci[i - 1]) > 3);
    const righePagina = yRighe.map(y => ({ y, pezzi: [] }));
    if (righePagina.length === 0) continue;

    for (const el of elementi) {
      if (el.x < colonne.inizioData) continue;      // colonne iniziali (agenzia, codici)
      if (el.y > yRighe[0] + 12) continue;          // intestazione, sopra la prima riga
      let migliore = righePagina[0], distanza = Infinity;
      for (const r of righePagina) {
        const d = Math.abs(r.y - el.y);
        if (d < distanza) { distanza = d; migliore = r; }
      }
      migliore.pezzi.push(el);
    }
    righe.push(...righePagina);
  }

  // --- lettura delle colonne di ogni riga ---
  const lezioni = [], eventi = [], errori = [];
  let ultimaData = null, sommaOre = 0, progressivoFinale = null, righeControllate = 0;

  righe.forEach((riga, indice) => {
    const inCol = (da, a) => riga.pezzi.filter(p => p.x >= da && p.x < a);
    const trova = (da, a, re) => inCol(da, a).map(p => p.s).find(s => re.test(s));

    const data = trova(colonne.inizioData, colonne.inizioOrario, RE_DATA);
    const orario = trova(colonne.inizioOrario, colonne.inizioOre, RE_ORARIO);
    const ore = trova(colonne.inizioOre, colonne.inizioTipo, RE_INTERO);
    const tipo = inCol(colonne.inizioTipo, colonne.inizioProgressivo).map(p => p.s).join(" ").toLowerCase();
    const progressivo = trova(colonne.inizioProgressivo, colonne.inizioArgomento, RE_INTERO);
    const argomento = inCol(colonne.inizioArgomento, colonne.inizioUf)
      .sort((a, b) => b.y - a.y || a.x - b.x)       // righe di testo dall'alto in basso
      .map(p => p.s).join(" ").replace(/\s+/g, " ").trim();
    const uf = trova(colonne.inizioUf, colonne.inizioDocente, RE_UF);

    if (data) ultimaData = dataIso(data);
    if (!orario) {
      // riga senza lezione: controllo solo il progressivo
      if (progressivo !== undefined) controllaProgressivo(progressivo);
      return;
    }

    const [, h1, m1, h2, m2] = orario.match(RE_ORARIO);
    const inizio = `${h1.padStart(2, "0")}:${m1}`;
    const fine = `${h2.padStart(2, "0")}:${m2}`;
    const durata = (Number(h2) * 60 + Number(m2) - Number(h1) * 60 - Number(m1)) / 60;

    if (!ultimaData) { errori.push(`Riga ${indice + 1}: lezione senza data.`); return; }

    if (uf) {
      const oreNum = Number(ore);
      if (!ore) errori.push(`${formattaDataCal(ultimaData)} ${inizio}: ore mancanti.`);
      else if (oreNum !== durata) errori.push(`${formattaDataCal(ultimaData)} ${inizio}–${fine}: segna ${oreNum} h ma l'orario dura ${durata} h.`);
      sommaOre += oreNum || 0;
      lezioni.push({ data: ultimaData, inizio, fine, ore: oreNum, uf,
                     tipo: tipo.includes("lab") ? "laboratorio" : tipo.includes("stage") ? "stage" : "aula",
                     argomento });
    } else if (argomento) {
      // orario senza materia ma con un titolo: evento senza ore (es. "Climate Fresk")
      eventi.push({ data: ultimaData, inizio, fine, nome: argomento.replace(/\?+$/, "") });
    }
    if (progressivo !== undefined) controllaProgressivo(progressivo);
  });

  // Il controllo chiave: la colonna "totale ore progressivo" deve coincidere
  // con la somma delle ore lette fino a quella riga
  function controllaProgressivo(valore) {
    righeControllate++;
    progressivoFinale = Number(valore);
    if (Number(valore) !== sommaOre && errori.length < 20) {
      errori.push(`Ore progressive: il PDF dice ${valore}, ma la somma delle ore lette è ${sommaOre}.`);
    }
  }

  if (lezioni.length === 0) errori.push("Nessuna lezione trovata nel PDF.");
  if (righeControllate === 0) errori.push("Colonna delle ore progressive non trovata: non posso verificare la lettura.");

  return {
    ok: errori.length === 0,
    errore: errori.length ? errori.join("\n") : null,
    lezioni,
    eventi,
    oreTotali: sommaOre,
    progressivoFinale,
    righeControllate
  };
}

// Dalle parole dell'intestazione ricavo dove inizia ogni colonna:
// il confine tra due colonne è a metà strada tra le loro intestazioni.
function trovaColonne(elementiPagina1) {
  const xDi = re => {
    const el = elementiPagina1.find(e => re.test(e.s));
    return el ? el.x : null;
  };
  const x = {
    data: xDi(/^DATA$/i),
    orario: xDi(/^ORARIO$/i),
    ore: xDi(/^TOTALE$/i),                // "TOTALE / ORE / GIORNATA"
    tipo: xDi(/^TIPOLOGIA/i),
    progressivo: xDi(/^PROGRESSIVO$/i),
    argomento: xDi(/^ARGOMENTO$/i),
    uf: xDi(/^MODULO$/i),                 // "MODULO / UF"
    docente: xDi(/^DOCENTE$/i)
  };
  if (Object.values(x).some(v => v === null)) return null;
  const meta = (a, b) => (a + b) / 2;
  return {
    inizioData: x.data - 20,
    inizioOrario: meta(x.data, x.orario),
    inizioOre: meta(x.orario, x.ore),
    inizioTipo: meta(x.ore, x.tipo),
    inizioProgressivo: meta(x.tipo, x.progressivo),
    inizioArgomento: meta(x.progressivo, x.argomento),
    inizioUf: meta(x.argomento, x.uf),
    inizioDocente: meta(x.uf, x.docente)
  };
}

// "rev 10 del 02_12_2026" nel nome del file → { revisione: 10, data: "2026-12-02" }
// Tra le parole accetto spazi, trattini bassi, trattini e punti in qualsiasi
// combinazione: "rev_10_del_02_12_2026", "Rev.10 del 2-12-26", "rev10del02.12.2026"…
function revisioneDaNomeFile(nome) {
  const sep = "[\\s_.\\-]*";
  const re = new RegExp(`rev${sep}(\\d+)${sep}del${sep}(\\d{1,2})[\\s_.\\-\\/]+(\\d{1,2})[\\s_.\\-\\/]+(\\d{2,4})`, "i");
  const m = nome.match(re);
  if (!m) return { revisione: null, data: null };
  const anno = m[4].length === 2 ? "20" + m[4] : m[4];
  return { revisione: Number(m[1]), data: `${anno}-${m[3].padStart(2, "0")}-${m[2].padStart(2, "0")}` };
}

function dataIso(ggmmaaaa) {
  const [, g, m, a] = ggmmaaaa.match(RE_DATA);
  return `${a}-${m}-${g}`;
}

function formattaDataCal(iso) {
  const [a, m, g] = iso.split("-");
  return `${g}/${m}/${a}`;
}


// ---------------------------------------------------------------------
//  3. Unione con il modello attuale
// ---------------------------------------------------------------------
//
//  Regole:
//   - le lezioni del PDF sostituiscono quelle del modello NEL PERIODO COPERTO
//     dal PDF; le lezioni fuori periodo restano (es. un PDF del 2° anno non
//     cancella il 1° anno);
//   - materia già esistente: aggiorno ore, inizio e fine; nome, modulo, anno,
//     "valutata" e note restano quelli attuali;
//   - materia nuova: la creo; se il suo modulo non esiste, creo anche il modulo
//     con un nome provvisorio;
//   - materia che nel PDF non c'è più: resta, con le ore delle lezioni rimaste,
//     e viene segnalata nell'anteprima.

// Piccole correzioni di refusi visti nei calendari
const CORREZIONI_NOMI = [["macchime", "macchine"], ["Problemsetting", "Problem setting"]];

function pulisciNome(testo) {
  let s = testo.replace(/\s*\(lezione in eccesso\)\s*/i, " ").replace(/\s+/g, " ").trim();
  for (const [errato, giusto] of CORREZIONI_NOMI) s = s.replace(errato, giusto);
  return s;
}

function unisciCalendario(modello, analisi, revisione) {
  const copia = JSON.parse(JSON.stringify(modello));     // non modifico l'originale
  const date = analisi.lezioni.map(l => l.data).sort();
  const primo = date[0], ultimo = date[date.length - 1];
  const nelPeriodo = d => d >= primo && d <= ultimo;

  // anno di corso dalla data: es. biennio 2026-2028 → dal 1/8/2027 è il 2° anno
  const annoInizio = Number(String(copia.corso.biennio).slice(0, 4));
  const annoDiCorso = d => (d >= `${annoInizio + 1}-08-01` ? 2 : 1);

  // --- lezioni ---
  const lezioniTenute = copia.lezioni.filter(l => !nelPeriodo(l.data));
  const lezioniNuove = analisi.lezioni.map(l => ({ data: l.data, inizio: l.inizio, fine: l.fine, ore: l.ore, uf: l.uf, tipo: l.tipo }));
  copia.lezioni = [...lezioniTenute, ...lezioniNuove].sort((a, b) => (a.data + a.inizio).localeCompare(b.data + b.inizio));
  copia.eventi_senza_ore = [
    ...(copia.eventi_senza_ore || []).filter(e => !nelPeriodo(e.data)),
    ...analisi.eventi
  ].sort((a, b) => (a.data + a.inizio).localeCompare(b.data + b.inizio));

  // --- materie: ricalcolo ore, inizio e fine dalle lezioni ---
  const riepilogo = {};
  for (const l of copia.lezioni) {
    const r = riepilogo[l.uf] ??= { ore: 0, inizio: l.data, fine: l.data };
    r.ore += l.ore;
    if (l.data < r.inizio) r.inizio = l.data;
    if (l.data > r.fine) r.fine = l.data;
  }
  // nome per le materie nuove: preferisco l'argomento che inizia con "Teoria", altrimenti il primo
  const nomiDalPdf = {};
  for (const l of analisi.lezioni) {
    if (!nomiDalPdf[l.uf] || /^teoria/i.test(l.argomento)) nomiDalPdf[l.uf] = pulisciNome(l.argomento);
  }

  const modifiche = { nuove: [], cambiate: [], scomparse: [], moduliNuovi: [], invariate: 0 };
  const prima = Object.fromEntries(modello.materie.map(m => [m.uf, m]));

  for (const m of copia.materie) {
    const r = riepilogo[m.uf];
    const vecchia = prima[m.uf];
    if (!r) { modifiche.scomparse.push({ uf: m.uf, nome: m.nome }); continue; }
    const dettagli = [];
    if (r.ore !== vecchia.ore) dettagli.push(`ore ${vecchia.ore} → ${r.ore}`);
    if (r.inizio !== vecchia.inizio || r.fine !== vecchia.fine) {
      dettagli.push(`periodo ${formattaDataCal(vecchia.inizio)}–${formattaDataCal(vecchia.fine)} → ${formattaDataCal(r.inizio)}–${formattaDataCal(r.fine)}`);
    }
    m.ore = r.ore; m.inizio = r.inizio; m.fine = r.fine;
    if (dettagli.length) modifiche.cambiate.push({ uf: m.uf, nome: m.nome, dettagli });
    else modifiche.invariate++;
  }
  // materie scomparse dal calendario: restano (potrebbero avere voti), con 0 ore
  for (const s of modifiche.scomparse) {
    const m = copia.materie.find(x => x.uf === s.uf);
    s.oreRimaste = m.ore = 0;
  }

  // materie nuove
  for (const uf of Object.keys(riepilogo)) {
    if (prima[uf]) continue;
    const r = riepilogo[uf];
    const codiceModulo = uf.split(".")[0];
    if (!copia.moduli.some(mod => mod.codice === codiceModulo)) {
      copia.moduli.push({ codice: codiceModulo, nome: `Modulo ${codiceModulo}`, nome_provvisorio: true, ore_bando: null });
      modifiche.moduliNuovi.push(codiceModulo);
    }
    const nuova = { uf, modulo: codiceModulo, anno: annoDiCorso(r.inizio), nome: nomiDalPdf[uf] || `Materia ${uf}`,
                    tipo: "aula", ore: r.ore, valutata: true, inizio: r.inizio, fine: r.fine, note: null };
    copia.materie.push(nuova);
    modifiche.nuove.push({ uf, nome: nuova.nome, ore: r.ore, anno: nuova.anno });
  }

  // ordino materie e moduli per codice (8.2 prima di 8.10, 9 prima di 11)
  const perCodice = (a, b) => {
    const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
    return pa[0] - pb[0] || (pa[1] || 0) - (pb[1] || 0);
  };
  copia.materie.sort((a, b) => perCodice(a.uf, b.uf));
  modifiche.nuove.sort((a, b) => perCodice(a.uf, b.uf));
  modifiche.cambiate.sort((a, b) => perCodice(a.uf, b.uf));
  copia.moduli.sort((a, b) => perCodice(a.codice, b.codice));

  // revisione del calendario
  copia.corso.calendario = {
    revisione: revisione.revisione ?? copia.corso.calendario.revisione,
    data: revisione.data ?? copia.corso.calendario.data
  };

  const oreTotali = m => m.materie.reduce((t, x) => t + x.ore, 0);
  return {
    modello: copia,
    modifiche,
    riepilogo: {
      periodo: [primo, ultimo],
      lezioni: analisi.lezioni.length,
      orePrima: oreTotali(modello),
      oreDopo: oreTotali(copia),
      revisionePrima: modello.corso.calendario,
      revisioneDopo: copia.corso.calendario
    }
  };
}


// Per il collaudo fuori dal browser (Node): rende disponibili le funzioni
if (typeof module !== "undefined") {
  module.exports = { analizzaCalendario, unisciCalendario, revisioneDaNomeFile, trovaColonne };
}
