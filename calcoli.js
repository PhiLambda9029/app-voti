// =====================================================================
//  calcoli.js — Passo 2: il motore di calcolo
// =====================================================================
//
//  Qui ci sono SOLO calcoli: nessuna funzione tocca la pagina.
//  Ogni funzione riceve i dati che le servono e restituisce un risultato.
//  In questo modo si possono collaudare una per una (vedi test.html).
//
//  Come sono fatti i dati personali (verranno salvati più avanti):
//
//   Prova (un compito con il suo voto):
//     { data: "2026-11-20", voto: 70, materie: ["7.1", "7.2"], peso: 1 }
//       - materie: le UF che quella prova copre (una o più)
//       - peso: facoltativo, serve solo se una materia ha più prove con peso diverso
//
//   Assenza:
//     { data: "2026-12-11", uf: "6.2", ore: 2 }
//       - ore: le ore perse, calcolate con orePerse() al momento dell'inserimento
// =====================================================================


// ---------------------------------------------------------------------
//  Arrotondamento
// ---------------------------------------------------------------------

// Arrotonda secondo la regola del modulo: con "mezzo_per_eccesso" e 0 decimali
// 59,5 → 60   59,49 → 59   58,5 → 59
//
// Il "+ 1e-9" è una piccola correzione: nei computer i numeri decimali non sono
// sempre esatti (59,5 potrebbe essere salvato come 59,4999999999). Aggiungendo
// un valore minuscolo si evita che un ,5 venga arrotondato per difetto.
function arrotonda(valore, regolaArrotondamento) {
  const fattore = Math.pow(10, regolaArrotondamento.decimali);   // 10^decimali
  if (regolaArrotondamento.metodo === "mezzo_per_eccesso") {
    return Math.floor(valore * fattore + 0.5 + 1e-9) / fattore;
  }
  return valore;   // metodo sconosciuto: nessun arrotondamento
}


// ---------------------------------------------------------------------
//  Voto di una materia
// ---------------------------------------------------------------------

// Restituisce il voto della materia "uf", oppure null se non ha ancora prove.
//
//   media semplice:  (p1 + p2 + … + pn) / n
//   media pesata:    (p1·w1 + p2·w2 + …) / (w1 + w2 + …)
function votoMateria(uf, prove, regoleVoti) {
  // tiene solo le prove che coprono questa materia
  const proveMateria = prove.filter(p => p.materie.includes(uf));
  if (proveMateria.length === 0) return null;

  if (regoleVoti.voto_materia.prove_multiple === "media_pesata") {
    let somma = 0, sommaPesi = 0;
    for (const p of proveMateria) {
      const peso = p.peso ?? 1;          // "??" = se peso manca, usa 1
      somma += p.voto * peso;
      sommaPesi += peso;
    }
    return somma / sommaPesi;
  }

  // default: media semplice
  const somma = proveMateria.reduce((tot, p) => tot + p.voto, 0);
  return somma / proveMateria.length;
}


// ---------------------------------------------------------------------
//  Voto di un modulo
// ---------------------------------------------------------------------

// Media pesata sulle ore, calcolata solo sulle materie che hanno già un voto:
//
//   V_modulo = Σ(Vi · hi) / Σhi
//
// Restituisce un oggetto con tutto quello che serve per mostrare il modulo.
function votoModulo(codiceModulo, materie, prove, regoleVoti) {
  // materie del modulo che prendono voto (quelle "valutata: false" non contano)
  const materieModulo = materie.filter(m => m.modulo === codiceModulo && m.valutata);

  let sommaVotiPerOre = 0;
  let oreValutate = 0;
  let oreTotali = 0;

  for (const m of materieModulo) {
    oreTotali += m.ore;
    const voto = votoMateria(m.uf, prove, regoleVoti);
    if (voto !== null) {
      sommaVotiPerOre += voto * m.ore;
      oreValutate += m.ore;
    }
  }

  if (oreValutate === 0) {
    return { media: null, arrotondato: null, sufficiente: null, oreValutate, oreTotali };
  }

  const media = sommaVotiPerOre / oreValutate;
  const arrotondato = arrotonda(media, regoleVoti.arrotondamento);
  return {
    media,                                         // es. 58.5
    arrotondato,                                   // es. 59
    sufficiente: arrotondato >= regoleVoti.sufficienza,
    oreValutate,                                   // ore delle materie con voto
    oreTotali                                      // ore di tutte le materie valutate del modulo
  };
}


// ---------------------------------------------------------------------
//  Quanto mi serve
// ---------------------------------------------------------------------

// Che voto medio devo prendere nelle materie che mancano per arrivare
// all'obiettivo T nel modulo?
//
//   x = (T · H_tot − Σ_valutate(Vi · hi)) / H_mancanti
//
// Se contaArrotondamento è true, l'obiettivo diventa la soglia minima che
// arrotondata dà T (con 0 decimali: T − 0,5, cioè 59,5 per avere 60).
function quantoMiServe(codiceModulo, obiettivo, materie, prove, regoleVoti, contaArrotondamento = true) {
  const materieModulo = materie.filter(m => m.modulo === codiceModulo && m.valutata);

  let sommaVotiPerOre = 0, oreTotali = 0, oreMancanti = 0;
  for (const m of materieModulo) {
    oreTotali += m.ore;
    const voto = votoMateria(m.uf, prove, regoleVoti);
    if (voto === null) oreMancanti += m.ore;
    else sommaVotiPerOre += voto * m.ore;
  }

  // soglia effettiva da raggiungere
  let soglia = obiettivo;
  if (contaArrotondamento && regoleVoti.arrotondamento.metodo === "mezzo_per_eccesso") {
    soglia = obiettivo - 0.5 / Math.pow(10, regoleVoti.arrotondamento.decimali);
  }

  if (oreMancanti === 0) {
    // niente più da fare: dico solo se l'obiettivo è raggiunto
    const media = oreTotali > 0 ? sommaVotiPerOre / oreTotali : null;
    return { votoNecessario: null, oreMancanti: 0, soglia, giaRaggiunto: media !== null && media >= soglia, raggiungibile: false };
  }

  const votoNecessario = (soglia * oreTotali - sommaVotiPerOre) / oreMancanti;
  return {
    votoNecessario,                                       // es. 59.9
    oreMancanti,                                          // es. 80
    soglia,                                               // es. 59.5
    giaRaggiunto: votoNecessario <= regoleVoti.minimo,    // anche con 0 ce la faccio
    raggiungibile: votoNecessario <= regoleVoti.massimo   // serve meno di 100
  };
}


// ---------------------------------------------------------------------
//  Ore perse in una lezione (quarto d'ora accademico)
// ---------------------------------------------------------------------

// Converte "09:16" in minuti dalla mezzanotte (556). Così confronto gli orari
// come numeri interi.
function inMinuti(orario) {
  const [ore, minuti] = orario.split(":").map(Number);
  return ore * 60 + minuti;
}

// lezione:  { inizio: "09:00", fine: "13:00", ore: 4 }
// presenza: { entrata: "09:16" }  oppure  { uscita: "12:44" }
//           oppure entrambi, oppure {} / null = assente tutto il giorno
//
// La lezione viene divisa in blocchi da un'ora. Per ogni blocco conto i minuti
// in cui non c'ero: se sono più della tolleranza (15), l'ora è persa.
function orePerse(lezione, presenza, regoleAssenze) {
  const qa = regoleAssenze.quarto_accademico;
  const inizio = inMinuti(lezione.inizio);
  const fine = inMinuti(lezione.fine);

  // assente tutto il giorno
  if (!presenza || (!presenza.entrata && !presenza.uscita)) return lezione.ore;

  // intervallo in cui ero presente (se manca un orario, vale quello della lezione)
  const arrivo = presenza.entrata ? inMinuti(presenza.entrata) : inizio;
  const partenza = presenza.uscita ? inMinuti(presenza.uscita) : fine;

  let perse = 0;
  for (let blocco = inizio; blocco < fine; blocco += 60) {
    const fineBlocco = Math.min(blocco + 60, fine);
    const durata = fineBlocco - blocco;

    // minuti di presenza in questo blocco = sovrapposizione tra
    // [arrivo, partenza] e [blocco, fineBlocco]
    const presente = Math.max(0, Math.min(partenza, fineBlocco) - Math.max(arrivo, blocco));
    const assente = durata - presente;

    const persa = qa.esattamente_15_ora_persa
      ? assente >= qa.minuti_tolleranza
      : assente > qa.minuti_tolleranza;
    if (persa) perse++;
  }
  return perse;
}


// ---------------------------------------------------------------------
//  Riepilogo assenze
// ---------------------------------------------------------------------

// Somma le ore perse e le confronta con il limite:
//
//   limite = ore_totali_corso · soglia% / 100     (1800 · 20 / 100 = 360)
//
// Arrivare al limite significa già essere esclusi, quindi "rimaste" sono le
// ore che si possono ancora perdere restando sotto.
function riepilogoAssenze(assenze, regoleAssenze) {
  const usate = assenze.reduce((tot, a) => tot + a.ore, 0);
  const limite = regoleAssenze.ore_totali_corso * regoleAssenze.soglia_esclusione_percentuale / 100;
  const percentualeLimite = usate / limite * 100;

  let colore = "verde";
  if (percentualeLimite >= regoleAssenze.colori.rosso_da_percentuale_limite) colore = "rosso";
  else if (percentualeLimite >= regoleAssenze.colori.giallo_da_percentuale_limite) colore = "giallo";

  // Le ore si perdono a unità intere: se il limite stesso esclude (360 = escluso),
  // il massimo che posso perdere in tutto è 359.
  const massimoPerdibile = regoleAssenze.limite_raggiunto_esclude
    ? Math.ceil(limite) - 1
    : Math.floor(limite);

  return {
    usate,                                    // ore già perse
    limite,                                   // 360
    rimaste: Math.max(0, limite - usate),     // distanza dal limite
    ancoraPerdibili: Math.max(0, massimoPerdibile - usate),  // ore intere che posso ancora perdere senza essere escluso
    percentualeLimite,                        // quanta parte del limite ho consumato
    colore,
    escluso: regoleAssenze.limite_raggiunto_esclude ? usate >= limite : usate > limite
  };
}


// ---------------------------------------------------------------------
//  Media annuale (PROVVISORIA: la regola ufficiale non è ancora nota)
// ---------------------------------------------------------------------

// Per ogni modulo considero solo le materie dell'anno richiesto e ne prendo
// il voto arrotondato. Poi calcolo la media in due modi:
//
//   semplice:     (V_mod1 + V_mod2 + …) / numero moduli con voto
//   pesata ore:   Σ(V_mod · ore valutate del modulo) / Σ ore valutate
//
// Quando saprai qual è quella giusta, l'altra si toglierà.
function mediaAnnuale(anno, materie, prove, regoleVoti) {
  const materieAnno = materie.filter(m => m.anno === anno);
  // codici dei moduli presenti in quell'anno, senza ripetizioni
  const codici = [...new Set(materieAnno.map(m => m.modulo))];

  let sommaSemplice = 0, sommaPesata = 0, oreTotali = 0, conVoto = 0;
  for (const codice of codici) {
    const v = votoModulo(codice, materieAnno, prove, regoleVoti);
    if (v.arrotondato === null) continue;          // modulo ancora senza voti
    conVoto++;
    sommaSemplice += v.arrotondato;
    sommaPesata += v.arrotondato * v.oreValutate;
    oreTotali += v.oreValutate;
  }

  if (conVoto === 0) return { semplice: null, pesataOre: null, moduliConVoto: 0, moduliTotali: codici.length };
  return {
    semplice: sommaSemplice / conVoto,
    pesataOre: sommaPesata / oreTotali,
    moduliConVoto: conVoto,
    moduliTotali: codici.length
  };
}


// ---------------------------------------------------------------------
//  Dati per il grafico dell'andamento
// ---------------------------------------------------------------------

// Ordina le prove per data e, per ognuna, calcola anche la "media progressiva":
// la media di tutte le prove fino a quel momento, pesata sulle ore delle
// materie che ogni prova copre (una prova su 7.1 + 7.2 pesa 16 h).
function datiAndamento(prove, materie) {
  const oreDi = uf => (materie.find(m => m.uf === uf) || { ore: 0 }).ore;
  const ordinate = [...prove].sort((a, b) => a.data.localeCompare(b.data));

  let somma = 0, ore = 0;
  return ordinate.map(p => {
    const oreProva = p.materie.reduce((tot, uf) => tot + oreDi(uf), 0);
    somma += p.voto * oreProva;
    ore += oreProva;
    return {
      data: p.data,
      voto: p.voto,
      materie: p.materie,
      mediaProgressiva: ore > 0 ? somma / ore : p.voto
    };
  });
}
