// =====================================================================
//  app.js — le schermate (Riepilogo, Aggiungi/Modifica, Elenco)
// =====================================================================
//
//  L'app è divisa in file JavaScript, caricati in quest'ordine:
//   - librerie/chart.umd.js → Chart.js, la libreria che disegna il grafico
//   - calcoli.js  → solo calcoli (voti, medie, ore perse…), collaudati da test.html
//   - librerie/firebase-sdk.js + firebase-config.js → collegamento a Firebase
//   - archivio.js → login e salvataggio dei tuoi dati su Firebase
//   - app.js      → questo file: legge i dati, li mostra e gestisce i pulsanti
//
//  Lo "stato" dell'app sono tre variabili:
//   - modello:   il file del corso (materie, lezioni, regole) — non cambia
//   - personali: i tuoi dati { prove: [...], assenze: [...] } — cambiano
//   - modifica:  null se sto aggiungendo; { tipo, id } se sto modificando una voce
//  Ogni volta che "personali" cambia: salvo e ridisegno le schermate.
// =====================================================================

const FILE_MODELLO = "modello-corso-irs-2026-2028.json";

// Identificativo del calendario condiviso in Firestore: documento "corsi/irs-2026-2028"
const ID_CORSO = "irs-2026-2028";
let modelloDaFile = null;        // il modello del file JSON (usato finché non arriva quello condiviso)
let corsoCondiviso = null;       // il documento condiviso così com'è (null = non ancora pubblicato)
let amministratoreCorso = false; // true se posso importare il calendario
let importazioneInCorso = null;  // risultato dell'ultima lettura del PDF, in attesa di conferma

let modello = null;
let personali = datiPersonaliVuoti();
let modifica = null;
let grafico = null;          // l'oggetto Chart.js, per poterlo ridisegnare


// =====================================================================
//  1. AVVIO
// =====================================================================

async function avvia() {
  try {
    const risposta = await fetch(FILE_MODELLO);
    if (!risposta.ok) throw new Error("File non trovato");
    iniziaCon(await risposta.json());
  } catch (errore) {
    // Pagina aperta con doppio clic: faccio scegliere il file a mano
    console.warn("Caricamento automatico non riuscito:", errore);
    document.getElementById("carica-manuale").hidden = false;
    document.getElementById("titolo-corso").textContent = "Scegli il file modello";
  }
}

document.getElementById("scegli-file").addEventListener("change", async (evento) => {
  const file = evento.target.files[0];
  if (!file) return;
  try {
    iniziaCon(JSON.parse(await file.text()));
    document.getElementById("carica-manuale").hidden = true;
  } catch {
    avvisa("File non valido", "Il file scelto non è un modello del corso.");
  }
});

// Chiamata una volta sola, quando il modello è caricato
function iniziaCon(datiModello) {
  modello = datiModello;
  modelloDaFile = datiModello;
  aggiornaIntestazione();

  preparaFormAssenza();
  preparaFormVoto();

  // Collegamento a Firebase: da qui in poi tutto dipende dal login
  inizializzaArchivio();
  osservaUtente(alCambioUtente);
}

function aggiornaIntestazione() {
  const c = modello.corso;
  document.getElementById("titolo-corso").textContent = c.nome;
  document.getElementById("sottotitolo").textContent =
    `${c.istituto} · ${c.biennio} · calendario rev. ${c.calendario.revisione} del ${formattaData(c.calendario.data)}`;
}

// Dopo ogni modifica dei dati: aggiorno subito lo schermo e invio a Firebase.
// Non aspetto la risposta del server: la cache locale è già aggiornata,
// e senza internet la modifica parte appena torna la connessione.
function aggiornaDati() {
  ridisegna();
  salvaDatiPersonali(personali).catch(errore => {
    console.error("Salvataggio non riuscito:", errore);
    avvisa("Salvataggio non riuscito", errore.message);
  });
}


// =====================================================================
//  1b. LOGIN E SINCRONIZZAZIONE
// =====================================================================

let migrazioneValutata = false;      // la domanda "copio i dati del browser?" va fatta una volta sola

// Chiamata da Firebase ogni volta che entri o esci
function alCambioUtente(utente) {
  const collegato = utente !== null;
  document.getElementById("vista-login").hidden = collegato;
  document.getElementById("barra").hidden = !collegato;
  document.getElementById("utente").hidden = !collegato;

  if (!collegato) {
    for (const sezione of document.querySelectorAll(".vista")) sezione.hidden = true;
    personali = datiPersonaliVuoti();
    migrazioneValutata = false;
    corsoCondiviso = null;
    amministratoreCorso = false;
    applicaModello(modelloDaFile);
    return;
  }

  document.getElementById("utente-email").textContent = utente.email;
  mostraVista("riepilogo");
  ascoltaCorso(ID_CORSO, alArrivoCorso);
  ascoltaDatiPersonali(alArrivoDati);
}

// Arriva (o cambia) il calendario condiviso. Se non esiste ancora, uso il file JSON.
function alArrivoCorso(dati) {
  corsoCondiviso = dati;
  const io = utenteCorrente();
  // Se il calendario condiviso non esiste ancora, mostro il pulsante di importazione:
  // sarà comunque Firestore a decidere chi può pubblicare (regole di sicurezza).
  amministratoreCorso = !dati || (dati.amministratori || []).includes(io && io.uid);

  if (dati) {
    const { amministratori, aggiornato, ...soloModello } = dati;   // tolgo i campi di servizio
    applicaModello(soloModello);
  } else {
    applicaModello(modelloDaFile);
  }
}

// Sostituisce il modello del corso e aggiorna tutto ciò che ne dipende
function applicaModello(nuovo) {
  modello = nuovo;
  aggiornaIntestazione();
  riempiModuliVoto();
  mostraLezioniDelGiorno();
  ridisegna();
}

// Chiamata subito dopo il login e poi a ogni cambiamento dei dati
// (anche se il cambiamento arriva da un altro dispositivo)
function alArrivoDati(dati, stato) {
  personali = dati;
  ridisegna();
  aggiornaStatoSync(stato);

  // Prima volta nel cloud: se il browser ha dati della versione senza login, propongo di copiarli.
  // Aspetto la risposta del server (daCache = false) per essere sicuro che il documento non esista.
  if (!migrazioneValutata && !stato.daCache) {
    migrazioneValutata = true;
    const locali = datiLocaliDaCopiare();
    if (!stato.esiste && locali) {
      const msg = `In questo browser ci sono ${locali.prove.length} voti e ${locali.assenze.length} assenze ` +
                  `inseriti prima del login. Vuoi copiarli nel tuo account?`;
      segnaDatiLocaliCopiati();
      chiediConferma("Copiare i dati nel tuo account?", msg, "Copia").then(ok => {
        if (ok) { personali = locali; aggiornaDati(); }
      });
    }
  }
}

function aggiornaStatoSync(stato) {
  const el = document.getElementById("stato-sync");
  if (stato.inSospeso) { el.textContent = "● in attesa di invio"; el.className = "stato-sync attesa"; }
  else if (stato.daCache) { el.textContent = "● offline"; el.className = "stato-sync attesa"; }
  else { el.textContent = "● sincronizzato"; el.className = "stato-sync ok"; }
}

document.getElementById("accedi").addEventListener("click", async () => {
  mostraErrore("login-errore", "");
  try {
    await accedi();
  } catch (errore) {
    console.error(errore);
    let testo = "Accesso non riuscito: " + errore.message;
    if (errore.code === "auth/popup-closed-by-user") testo = "Hai chiuso la finestra di Google prima di scegliere l'account.";
    if (errore.code === "auth/popup-blocked") testo = "Il browser ha bloccato la finestra di Google: consenti i popup per questo sito e riprova.";
    if (errore.code === "auth/unauthorized-domain") {
      testo = `L'indirizzo "${location.hostname}" non è autorizzato: aggiungilo in Firebase → Authentication → Impostazioni → Domini autorizzati.`;
    }
    mostraErrore("login-errore", testo);
  }
});

document.getElementById("esci").addEventListener("click", () => esci());

function ridisegna() {
  disegnaRiepilogo();
  disegnaOggi();
  disegnaElenco();
}


// =====================================================================
//  2. NAVIGAZIONE TRA LE VISTE
// =====================================================================
// Ogni pulsante della barra ha data-vista="nome": mostro la sezione
// con id "vista-nome" e nascondo le altre.

for (const pulsante of document.querySelectorAll(".barra button")) {
  pulsante.addEventListener("click", () => mostraVista(pulsante.dataset.vista));
}

function mostraVista(nome) {
  // se esco da "Aggiungi" mentre stavo modificando, la modifica viene annullata
  if (nome !== "aggiungi" && modifica) esciModifica();

  for (const sezione of document.querySelectorAll(".vista")) {
    sezione.hidden = sezione.id !== `vista-${nome}`;
  }
  for (const pulsante of document.querySelectorAll(".barra button")) {
    pulsante.classList.toggle("attivo", pulsante.dataset.vista === nome);
  }
  document.getElementById("conferma").hidden = true;
  document.getElementById("conferma-elenco").hidden = true;

  // Entrando in "Aggiungi" (non in modifica), la data dell'assenza è quella del
  // giorno che stavi guardando nella scheda Oggi
  if (nome === "aggiungi" && !modifica && modello) {
    document.getElementById("assenza-data").value = giornoVisualizzato;
    mostraLezioniDelGiorno();
  }
  window.scrollTo(0, 0);
}


// =====================================================================
//  3. VISTA RIEPILOGO
// =====================================================================

function disegnaRiepilogo() {
  disegnaRiquadroAssenze();
  disegnaMedieAnnuali();
  disegnaGrafico();

  const contenitore = document.getElementById("moduli");
  contenitore.replaceChildren();
  for (const modulo of modello.moduli) {
    contenitore.appendChild(creaSchedaModulo(modulo));
  }
}

// --- Riquadro con la barra delle assenze ---
function disegnaRiquadroAssenze() {
  const r = riepilogoAssenze(personali.assenze, modello.regole.assenze);
  const box = document.getElementById("riquadro-assenze");
  box.replaceChildren();
  box.className = "riquadro-assenze";

  const riga = creaElemento("div", "riga-assenze");
  riga.append(
    creaElemento("div", "etichetta", "Ore di assenza"),
    creaElemento("div", "valore", `${formattaNumero(r.usate)} h`)
  );

  // La barra: un contenitore grigio con dentro una barra colorata larga X%
  const barra = creaElemento("div", "barra-assenze");
  const riempimento = creaElemento("div", `riempimento ${r.colore}`);
  riempimento.style.width = `${Math.min(100, r.percentualeLimite)}%`;
  barra.appendChild(riempimento);

  const testo = r.escluso
    ? "Limite raggiunto: non sei ammesso all'esame finale."
    : `Puoi perdere ancora ${r.ancoraPerdibili} h · limite ${formattaNumero(r.limite)} h (escluso)`;

  box.append(riga, barra, creaElemento("div", "tenue", testo));
}

// --- Media annuale, nei due modi possibili finché la regola non è nota ---
function disegnaMedieAnnuali() {
  const box = document.getElementById("medie-annuali");
  box.replaceChildren();
  const m = mediaAnnuale(1, modello.materie, personali.prove, modello.regole.voti);

  if (m.semplice === null) {
    box.appendChild(creaElemento("div", "tenue piccolo", "Media 1° anno: ancora nessun voto."));
    return;
  }
  box.append(
    creaMedia("Media 1° anno · semplice", m.semplice),
    creaMedia("Media 1° anno · pesata sulle ore", m.pesataOre),
    creaElemento("div", "tenue piccolo nota-medie",
      `Calcolata su ${m.moduliConVoto} moduli su ${m.moduliTotali}. Provvisoria: non sappiamo ancora quale delle due è quella ufficiale.`)
  );
}

function creaMedia(etichetta, valore) {
  const div = creaElemento("div", "media");
  div.append(
    creaElemento("div", "tenue piccolo", etichetta),
    creaElemento("div", "valore-media", formattaNumero(valore))
  );
  return div;
}

// --- Grafico dell'andamento dei voti (Chart.js) ---
function disegnaGrafico() {
  const punti = datiAndamento(personali.prove, modello.materie);
  const vuoto = punti.length === 0;
  document.getElementById("grafico-vuoto").hidden = !vuoto;
  document.querySelector(".contenitore-grafico").hidden = vuoto;

  // Chart.js non si "aggiorna" da solo: distruggo il grafico vecchio e ne creo uno nuovo
  if (grafico) { grafico.destroy(); grafico = null; }
  if (vuoto) return;

  // Leggo i colori dal CSS, così il grafico segue anche il tema scuro
  const css = getComputedStyle(document.documentElement);
  const colore = nome => css.getPropertyValue(nome).trim();
  const sufficienza = modello.regole.voti.sufficienza;

  // Asse verticale: da un po' sotto il voto più basso fino a 100
  const minimo = Math.min(...punti.map(p => p.voto), sufficienza);
  const inizioAsse = Math.max(0, Math.floor((minimo - 10) / 10) * 10);

  grafico = new Chart(document.getElementById("grafico-voti"), {
    type: "line",
    data: {
      labels: punti.map(p => formattaDataBreve(p.data)),        // asse orizzontale: le date
      datasets: [
        {
          label: "Voto della prova",
          data: punti.map(p => p.voto),
          borderColor: colore("--accento"),
          backgroundColor: colore("--accento"),
          // ogni punto rosso se insufficiente, blu se sufficiente
          pointBackgroundColor: punti.map(p => p.voto < sufficienza ? colore("--scarso") : colore("--accento")),
          pointBorderColor: punti.map(p => p.voto < sufficienza ? colore("--scarso") : colore("--accento")),
          pointRadius: 5,
          pointStyle: "circle",
          borderWidth: 2
        },
        {
          label: "Media progressiva",
          data: punti.map(p => p.mediaProgressiva),
          borderColor: colore("--tenue"),
          backgroundColor: colore("--tenue"),
          borderDash: [6, 4],
          pointRadius: 0,
          pointStyle: "line",
          borderWidth: 2
        },
        {
          label: `Sufficienza (${sufficienza})`,
          data: punti.map(() => sufficienza),
          borderColor: colore("--scarso"),
          backgroundColor: colore("--scarso"),
          borderDash: [2, 3],
          pointRadius: 0,
          pointStyle: "line",
          borderWidth: 1
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,           // usa l'altezza del contenitore
      animation: false,
      interaction: { mode: "index", intersect: false },
      scales: {
        y: { min: inizioAsse, max: 100, ticks: { color: colore("--tenue") }, grid: { color: colore("--bordo") } },
        x: { ticks: { color: colore("--tenue") }, grid: { display: false } }
      },
      plugins: {
        legend: { position: "bottom", labels: { color: colore("--tenue"), usePointStyle: true, boxWidth: 24 } },   // simboli a forma di punto/linea
        tooltip: {
          callbacks: {
            // titolo del fumetto: data completa
            title: elementi => formattaData(punti[elementi[0].dataIndex].data),
            // righe del fumetto
            label: el => {
              const p = punti[el.dataIndex];
              if (el.datasetIndex === 0) return `Voto ${p.voto} · ${p.materie.join(" + ")}`;
              if (el.datasetIndex === 1) return `Media progressiva ${formattaNumero(p.mediaProgressiva)}`;
              return el.dataset.label;
            }
          }
        }
      }
    }
  });
}

// --- Scheda di un modulo con voti e "quanto mi serve" ---
function creaSchedaModulo(modulo) {
  const regoleVoti = modello.regole.voti;
  const materie = modello.materie.filter(m => m.modulo === modulo.codice);
  const voto = votoModulo(modulo.codice, modello.materie, personali.prove, regoleVoti);

  const scheda = creaElemento("article", "modulo");

  // Testata: nome + voto del modulo
  const testa = creaElemento("div", "modulo-testa");
  const titolo = creaElemento("h2", null, `${modulo.codice} · ${modulo.nome}`);
  if (modulo.nome_provvisorio) {
    titolo.appendChild(creaElemento("span", "etichetta-provvisorio", "nome provvisorio"));
  }

  const blocco = creaElemento("div", "modulo-voto");
  if (voto.media === null) {
    blocco.appendChild(creaElemento("span", "pastiglia neutra", "—"));
  } else {
    blocco.append(
      creaElemento("span", "tenue piccolo", formattaNumero(voto.media)),
      creaElemento("span", `pastiglia ${voto.sufficiente ? "buona" : "scarsa"}`, voto.arrotondato)
    );
  }
  testa.append(titolo, blocco);
  scheda.appendChild(testa);

  // Tabella materie: UF, nome, ore, voto
  const tabella = document.createElement("table");
  tabella.innerHTML = `<thead><tr><th>UF</th><th>Materia</th>
    <th class="numero">Ore</th><th class="numero">Voto</th></tr></thead>`;
  const corpo = document.createElement("tbody");
  for (const m of materie) {
    const v = votoMateria(m.uf, personali.prove, regoleVoti);
    let testoVoto = "—";
    if (!m.valutata) testoVoto = "non valutata";
    else if (v !== null) testoVoto = formattaNumero(v);

    const riga = document.createElement("tr");
    const cellaNome = creaElemento("td", null, m.nome);
    if (m.note) cellaNome.appendChild(creaElemento("div", "nota", m.note));
    riga.append(
      creaElemento("td", "uf", m.uf),
      cellaNome,
      creaElemento("td", "numero", `${m.ore} h`),
      creaElemento("td", `numero ${v !== null && v < regoleVoti.sufficienza ? "rosso-testo" : ""}`, testoVoto)
    );
    corpo.appendChild(riga);
  }
  tabella.appendChild(corpo);
  scheda.appendChild(tabella);

  // Piede: quanto mi serve (solo se il modulo ha già almeno un voto)
  const q = quantoMiServe(modulo.codice, regoleVoti.sufficienza, modello.materie, personali.prove, regoleVoti);
  if (voto.media !== null && q.oreMancanti > 0) {
    let frase, classe = "info";
    if (q.giaRaggiunto) {
      frase = `Sufficienza già garantita, qualunque voto prendi nelle ${q.oreMancanti} h che mancano.`;
      classe = "info buona";
    } else if (!q.raggiungibile) {
      frase = `Per arrivare a ${regoleVoti.sufficienza} servirebbe ${formattaNumero(q.votoNecessario)} di media: non è più raggiungibile.`;
      classe = "info scarsa";
    } else {
      frase = `Per arrivare a ${regoleVoti.sufficienza} ti serve in media ${formattaNumero(q.votoNecessario)} nelle ${q.oreMancanti} h che mancano.`;
    }
    const piede = creaElemento("div", "modulo-piede");
    piede.appendChild(creaElemento("div", classe, frase));
    scheda.appendChild(piede);
  }
  return scheda;
}


// =====================================================================
//  3b. VISTA OGGI — le lezioni di un giorno
// =====================================================================
//  Mostra le lezioni del giorno scelto (all'apertura: oggi).
//  Le frecce saltano al giorno di lezione precedente/successivo,
//  così non si passa da sabati e domeniche vuoti.

let giornoVisualizzato = oggiISO();

// Elenco ordinato, senza ripetizioni, dei giorni in cui c'è almeno una lezione o un evento
function giorniDiLezione() {
  const giorni = new Set([...modello.lezioni.map(l => l.data), ...(modello.eventi_senza_ore || []).map(e => e.data)]);
  return [...giorni].sort();
}

function disegnaOggi() {
  const giorno = giornoVisualizzato;
  const oggi = oggiISO();
  document.getElementById("giorno-nome").textContent = nomeGiorno(giorno) + (giorno === oggi ? " · oggi" : "");
  document.getElementById("giorno-oggi").hidden = giorno === oggi;

  // frecce: disattivate se prima/dopo non ci sono altri giorni di lezione
  const giorni = giorniDiLezione();
  document.getElementById("giorno-precedente").disabled = !giorni.some(g => g < giorno);
  document.getElementById("giorno-successivo").disabled = !giorni.some(g => g > giorno);

  const box = document.getElementById("lezioni-giorno");
  box.replaceChildren();

  // lezioni ed eventi di quel giorno, in ordine di orario
  const voci = [
    ...modello.lezioni.filter(l => l.data === giorno).map(l => ({ ...l, evento: false })),
    ...(modello.eventi_senza_ore || []).filter(e => e.data === giorno).map(e => ({ ...e, evento: true }))
  ].sort((a, b) => a.inizio.localeCompare(b.inizio));

  if (voci.length === 0) {
    const vuoto = creaElemento("div", "giorno-vuoto");
    vuoto.appendChild(creaElemento("p", null, giorno === oggi ? "Nessuna lezione oggi." : "Nessuna lezione in questo giorno."));
    const prossima = modello.lezioni
      .filter(l => l.data > giorno)
      .sort((a, b) => (a.data + a.inizio).localeCompare(b.data + b.inizio))[0];
    if (prossima) {
      const m = trovaMateria(prossima.uf);
      vuoto.appendChild(creaElemento("p", "tenue",
        `Prossima lezione: ${nomeGiorno(prossima.data)} alle ${prossima.inizio} · ${prossima.uf} ${m ? m.nome : ""}`));
      const vai = creaElemento("button", "pulsante-vai", "Vai a quel giorno");
      vai.type = "button";
      vai.addEventListener("click", () => { giornoVisualizzato = prossima.data; disegnaOggi(); });
      vuoto.appendChild(vai);
    } else {
      vuoto.appendChild(creaElemento("p", "tenue", "Non ci sono altre lezioni nel calendario."));
    }
    box.appendChild(vuoto);
  } else {
    const scheda = creaElemento("div", "scheda-giorno");
    const adesso = new Date();
    const minutiAdesso = adesso.getHours() * 60 + adesso.getMinutes();
    const aMinuti = hhmm => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };

    for (const v of voci) {
      const riga = creaElemento("div", "lezione-giorno");
      // stato rispetto all'ora attuale (solo per il giorno di oggi)
      if (giorno === oggi && aMinuti(v.fine) <= minutiAdesso) riga.classList.add("passata");
      if (giorno === oggi && aMinuti(v.inizio) <= minutiAdesso && minutiAdesso < aMinuti(v.fine)) riga.classList.add("in-corso");
      if (v.evento) riga.classList.add("evento");

      // orario su due righe: inizio in evidenza, fine sotto
      const orario = creaElemento("div", "lezione-orario");
      orario.append(creaElemento("div", null, v.inizio), creaElemento("div", "tenue piccolo", `– ${v.fine}`));
      const corpo = creaElemento("div", "lezione-corpo");
      if (v.evento) {
        corpo.append(creaElemento("div", null, v.nome), creaElemento("div", "tenue piccolo", "evento senza ore di lezione"));
      } else {
        const m = trovaMateria(v.uf);
        const modulo = modello.moduli.find(x => x.codice === (m ? m.modulo : v.uf.split(".")[0]));
        const titolo = creaElemento("div");
        titolo.append(creaElemento("span", "uf", v.uf + " "), document.createTextNode(m ? m.nome : ""));
        const info = creaElemento("div", "lezione-info");
        info.append(
          creaElemento("span", "pastiglia neutra piccola", `${v.tipo} · ${v.ore} h`),
          creaElemento("span", "tenue piccolo", modulo ? `Modulo ${modulo.codice} · ${modulo.nome}` : "")
        );
        corpo.append(titolo, info);
      }
      if (riga.classList.contains("in-corso")) corpo.appendChild(creaElemento("div", "etichetta-in-corso", "in corso"));
      riga.append(orario, corpo);
      scheda.appendChild(riga);
    }
    box.appendChild(scheda);

    const oreGiorno = voci.filter(v => !v.evento).reduce((t, v) => t + v.ore, 0);
    box.appendChild(creaElemento("p", "tenue totale-giorno", `Totale giornata: ${oreGiorno} h di lezione`));
  }

  // assenze già registrate in quel giorno (solo da leggere)
  const oreAssenza = personali.assenze.filter(a => a.data === giorno).reduce((t, a) => t + a.ore, 0);
  if (oreAssenza > 0) {
    box.appendChild(creaElemento("p", "info", `Assenza registrata in questo giorno: ${oreAssenza} h`));
  }
}

document.getElementById("giorno-precedente").addEventListener("click", () => {
  const prima = giorniDiLezione().filter(g => g < giornoVisualizzato);
  if (prima.length) { giornoVisualizzato = prima[prima.length - 1]; disegnaOggi(); }
});
document.getElementById("giorno-successivo").addEventListener("click", () => {
  const dopo = giorniDiLezione().find(g => g > giornoVisualizzato);
  if (dopo) { giornoVisualizzato = dopo; disegnaOggi(); }
});
document.getElementById("giorno-oggi").addEventListener("click", () => {
  giornoVisualizzato = oggiISO();
  disegnaOggi();
});

// Ogni minuto aggiorno la scheda (lezione "in corso", lezioni passate, cambio di giorno)
let ultimoOggi = oggiISO();
setInterval(() => {
  if (!modello) return;
  const oggi = oggiISO();
  if (oggi !== ultimoOggi) {                 // è passata la mezzanotte con l'app aperta
    if (giornoVisualizzato === ultimoOggi) giornoVisualizzato = oggi;
    ultimoOggi = oggi;
  }
  if (!document.getElementById("vista-oggi").hidden) disegnaOggi();
}, 60 * 1000);

// "2026-12-14" → "lunedì 14 dicembre 2026"
function nomeGiorno(iso) {
  const [a, m, g] = iso.split("-").map(Number);
  return new Date(a, m - 1, g).toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
}


// =====================================================================
//  4. VISTA AGGIUNGI — interruttore Assenza / Voto
// =====================================================================

document.getElementById("scelta-assenza").addEventListener("click", () => scegliForm("assenza"));
document.getElementById("scelta-voto").addEventListener("click", () => scegliForm("voto"));

function scegliForm(quale) {
  document.getElementById("form-assenza").hidden = quale !== "assenza";
  document.getElementById("form-voto").hidden = quale !== "voto";
  document.getElementById("scelta-assenza").classList.toggle("attivo", quale === "assenza");
  document.getElementById("scelta-voto").classList.toggle("attivo", quale === "voto");
  document.getElementById("conferma").hidden = true;
}

function mostraConferma(id, testo) {
  const p = document.getElementById(id);
  p.textContent = testo;
  p.hidden = false;
}

function mostraErrore(id, testo) {
  const p = document.getElementById(id);
  p.textContent = testo;
  p.hidden = !testo;
}


// =====================================================================
//  5. FORM ASSENZA (solo data e ore)
// =====================================================================

function preparaFormAssenza() {
  const campoData = document.getElementById("assenza-data");
  campoData.value = oggiISO();
  campoData.addEventListener("change", mostraLezioniDelGiorno);
  document.getElementById("assenza-ore").addEventListener("input", () => {
    mostraErrore("assenza-errore", "");
    evidenziaSceltaRapida();
  });
  document.getElementById("form-assenza").addEventListener("submit", salvaAssenza);
  mostraLezioniDelGiorno();
}

// Solo un promemoria: mostra quali lezioni c'erano quel giorno secondo il calendario
// Mostra le lezioni del giorno scelto e crea i pulsanti rapidi per le ore:
// "Tutto il giorno · 8 h", "09:00–13:00 · 4 h", "14:00–18:00 · 4 h"
function mostraLezioniDelGiorno() {
  const data = document.getElementById("assenza-data").value;
  const lezioni = modello.lezioni.filter(l => l.data === data);
  const p = document.getElementById("assenza-calendario");
  const rapide = document.getElementById("assenza-rapide");
  rapide.replaceChildren();
  mostraErrore("assenza-errore", "");                 // nuova data: tolgo l'errore precedente

  // Senza lezioni in quella data non si possono registrare assenze:
  // nascondo il campo ore e il pulsante Salva
  const senzaLezioni = lezioni.length === 0;
  document.getElementById("assenza-ore-campo").hidden = senzaLezioni;
  document.getElementById("assenza-salva").hidden = senzaLezioni;
  p.className = senzaLezioni ? "nota" : "tenue piccolo";

  if (senzaLezioni) {
    p.textContent = "In questa data non ci sono lezioni in calendario: non si possono registrare assenze. Scegli un altro giorno.";
  } else {
    const oreGiorno = lezioni.reduce((t, l) => t + l.ore, 0);
    p.textContent = `In calendario: ${oreGiorno} h di lezione. Tocca per inserire le ore:`;
    const scelte = [];
    if (lezioni.length > 1) scelte.push({ testo: `Tutto il giorno · ${oreGiorno} h`, ore: oreGiorno });
    for (const l of lezioni) scelte.push({ testo: `${l.inizio}–${l.fine} · ${l.ore} h (${l.uf})`, ore: l.ore });
    for (const sc of scelte) {
      const b = creaElemento("button", "scelta-rapida", sc.testo);
      b.type = "button";
      b.addEventListener("click", () => {
        document.getElementById("assenza-ore").value = sc.ore;
        evidenziaSceltaRapida();
        mostraErrore("assenza-errore", "");
      });
      b.dataset.ore = sc.ore;
      rapide.appendChild(b);
    }
  }

  // ore già registrate in quel giorno (esclusa la voce che sto modificando)
  const gia = oreGiaRegistrate(data);
  const avviso = document.getElementById("assenza-gia");
  avviso.hidden = gia === 0;
  if (gia > 0) avviso.textContent = `Attenzione: in questo giorno hai già registrato ${gia} h di assenza.`;
  evidenziaSceltaRapida();
}

// Evidenzia il pulsante rapido che corrisponde alle ore scritte nel campo
function evidenziaSceltaRapida() {
  const ore = document.getElementById("assenza-ore").value;
  let trovato = false;
  for (const b of document.querySelectorAll("#assenza-rapide .scelta-rapida")) {
    const attivo = !trovato && b.dataset.ore === ore;   // solo il primo che corrisponde
    b.classList.toggle("attiva", attivo);
    if (attivo) trovato = true;
  }
}

function oreGiaRegistrate(data) {
  return personali.assenze
    .filter(a => a.data === data && !(modifica && modifica.tipo === "assenze" && a.id === modifica.id))
    .reduce((t, a) => t + a.ore, 0);
}

function salvaAssenza(evento) {
  evento.preventDefault();            // impedisce al browser di ricaricare la pagina
  document.getElementById("conferma").hidden = true;   // tolgo il messaggio del salvataggio precedente
  const data = document.getElementById("assenza-data").value;
  const ore = Number(document.getElementById("assenza-ore").value);

  if (!data) return mostraErrore("assenza-errore", "Scegli una data.");
  if (!Number.isInteger(ore) || ore < 1 || ore > 12) {
    return mostraErrore("assenza-errore", "Inserisci un numero di ore intero, da 1 a 12.");
  }
  // l'assenza è possibile solo nei giorni con lezioni, e non oltre le ore di lezione del giorno
  const oreGiorno = modello.lezioni.filter(l => l.data === data).reduce((t, l) => t + l.ore, 0);
  if (oreGiorno === 0) {
    return mostraErrore("assenza-errore", "In questa data non ci sono lezioni in calendario: non si possono registrare assenze.");
  }
  const gia = oreGiaRegistrate(data);
  if (gia + ore > oreGiorno) {
    return mostraErrore("assenza-errore", gia > 0
      ? `In quel giorno ci sono ${oreGiorno} h di lezione e ne hai già registrate ${gia}: puoi aggiungerne al massimo ${Math.max(0, oreGiorno - gia)}.`
      : `In quel giorno ci sono solo ${oreGiorno} h di lezione.`);
  }
  mostraErrore("assenza-errore", "");

  if (modifica) {
    // sostituisco la voce esistente, mantenendo il suo id
    personali.assenze = personali.assenze.map(a => a.id === modifica.id ? { id: a.id, data, ore } : a);
    aggiornaDati();
    esciModifica();
    mostraVista("elenco");
    mostraConferma("conferma-elenco", `Assenza modificata: ${ore} h il ${formattaData(data)}.`);
    return;
  }

  personali.assenze.push({ id: nuovoId(), data, ore });
  aggiornaDati();
  mostraConferma("conferma", `Assenza salvata: ${ore} h il ${formattaData(data)}.`);
  document.getElementById("assenza-ore").value = "";
}


// =====================================================================
//  6. FORM VOTO
// =====================================================================

function preparaFormVoto() {
  document.getElementById("voto-data").value = oggiISO();
  riempiModuliVoto();
  document.getElementById("voto-modulo").addEventListener("change", disegnaMaterieVoto);

  document.getElementById("form-voto").addEventListener("submit", salvaVoto);
  document.getElementById("voto-valore").addEventListener("input", () => mostraErrore("voto-errore", ""));
  document.getElementById("voto-materie").addEventListener("change", () => mostraErrore("voto-errore", ""));
  disegnaMaterieVoto();
}

// Elenco dei moduli nel menu a tendina (rifatto se cambia il calendario)
function riempiModuliVoto() {
  const select = document.getElementById("voto-modulo");
  const scelto = select.value;
  select.replaceChildren(...modello.moduli.map(mod => {
    const opt = creaElemento("option", null, `${mod.codice} · ${mod.nome}`);
    opt.value = mod.codice;
    return opt;
  }));
  if (modello.moduli.some(m => m.codice === scelto)) select.value = scelto;
  disegnaMaterieVoto();
}

// Caselle di spunta con le materie del modulo scelto
function disegnaMaterieVoto() {
  const codice = document.getElementById("voto-modulo").value;
  const contenitore = document.getElementById("voto-materie");
  contenitore.replaceChildren();
  for (const m of modello.materie.filter(m => m.modulo === codice && m.valutata)) {
    const label = creaElemento("label", "spunta");
    const casella = document.createElement("input");
    casella.type = "checkbox";
    casella.value = m.uf;
    label.append(casella, document.createTextNode(` ${m.uf} · ${m.nome} (${m.ore} h)`));
    contenitore.appendChild(label);
  }
}

function salvaVoto(evento) {
  evento.preventDefault();
  const regole = modello.regole.voti;
  const data = document.getElementById("voto-data").value;
  const testoVoto = document.getElementById("voto-valore").value;
  const voto = Number(testoVoto);
  const materie = [...document.querySelectorAll("#voto-materie input:checked")].map(c => c.value);
  const nota = document.getElementById("voto-nota").value.trim();

  // controlli prima di salvare
  if (!data) return mostraErrore("voto-errore", "Scegli la data della prova.");
  if (testoVoto === "" || isNaN(voto) || voto < regole.minimo || voto > regole.massimo) {
    return mostraErrore("voto-errore", `Inserisci un voto tra ${regole.minimo} e ${regole.massimo}.`);
  }
  if (materie.length === 0) return mostraErrore("voto-errore", "Spunta almeno una materia.");
  mostraErrore("voto-errore", "");

  if (modifica) {
    personali.prove = personali.prove.map(p =>
      p.id === modifica.id ? { ...p, data, voto, materie, nota } : p);   // "...p" copia i campi non toccati (es. peso)
    aggiornaDati();
    esciModifica();
    mostraVista("elenco");
    mostraConferma("conferma-elenco", `Voto modificato: ${voto} per ${materie.join(", ")}.`);
    return;
  }

  personali.prove.push({ id: nuovoId(), data, voto, materie, peso: 1, nota });
  aggiornaDati();
  mostraConferma("conferma", `Voto ${voto} salvato per ${materie.join(", ")}.`);

  // svuoto i campi per il prossimo inserimento
  document.getElementById("voto-valore").value = "";
  document.getElementById("voto-nota").value = "";
  for (const c of document.querySelectorAll("#voto-materie input")) c.checked = false;
}


// =====================================================================
//  7. MODIFICA DI UNA VOCE ESISTENTE
// =====================================================================
//  Riuso gli stessi form di "Aggiungi": li riempio con i valori della voce,
//  cambio il testo del pulsante e, al salvataggio, sostituisco la voce
//  invece di aggiungerne una nuova (vedi "if (modifica)" nei due salva…).

function avviaModifica(tipo, id) {
  mostraVista("aggiungi");
  modifica = { tipo, id };

  document.getElementById("interruttore").hidden = true;      // non si cambia tipo durante una modifica
  for (const b of document.querySelectorAll(".annulla-modifica")) b.hidden = false;
  const avviso = document.getElementById("avviso-modifica");
  avviso.hidden = false;

  if (tipo === "assenze") {
    const a = personali.assenze.find(x => x.id === id);
    scegliForm("assenza");
    document.getElementById("assenza-data").value = a.data;
    document.getElementById("assenza-ore").value = a.ore;
    mostraLezioniDelGiorno();
    document.getElementById("assenza-salva").textContent = "Salva modifiche";
    avviso.textContent = `Stai modificando l'assenza del ${formattaData(a.data)}.`;
  } else {
    const p = personali.prove.find(x => x.id === id);
    scegliForm("voto");
    document.getElementById("voto-data").value = p.data;
    document.getElementById("voto-valore").value = p.voto;
    document.getElementById("voto-nota").value = p.nota || "";
    // scelgo il modulo della prima materia e spunto le materie della prova
    const materia = trovaMateria(p.materie[0]);
    if (materia) document.getElementById("voto-modulo").value = materia.modulo;
    disegnaMaterieVoto();
    for (const c of document.querySelectorAll("#voto-materie input")) c.checked = p.materie.includes(c.value);
    document.getElementById("voto-salva").textContent = "Salva modifiche";
    avviso.textContent = `Stai modificando il voto del ${formattaData(p.data)}.`;
  }
}

// Riporta i form allo stato "aggiungi"
function esciModifica() {
  modifica = null;
  document.getElementById("interruttore").hidden = false;
  document.getElementById("avviso-modifica").hidden = true;
  for (const b of document.querySelectorAll(".annulla-modifica")) b.hidden = true;
  document.getElementById("assenza-salva").textContent = "Salva assenza";
  document.getElementById("voto-salva").textContent = "Salva voto";

  document.getElementById("assenza-data").value = oggiISO();
  document.getElementById("assenza-ore").value = "";
  mostraLezioniDelGiorno();
  document.getElementById("voto-data").value = oggiISO();
  document.getElementById("voto-valore").value = "";
  document.getElementById("voto-nota").value = "";
  for (const c of document.querySelectorAll("#voto-materie input")) c.checked = false;
  mostraErrore("assenza-errore", "");
  mostraErrore("voto-errore", "");
}

for (const b of document.querySelectorAll(".annulla-modifica")) {
  b.addEventListener("click", () => mostraVista("elenco"));      // mostraVista annulla la modifica
}


// =====================================================================
//  8. VISTA ELENCO e BACKUP
// =====================================================================

function disegnaElenco() {
  disegnaSezioneCalendario();
  // --- voti, dal più recente ---
  const voti = [...personali.prove].sort((a, b) => b.data.localeCompare(a.data));
  const boxVoti = document.getElementById("elenco-voti");
  boxVoti.replaceChildren();
  if (voti.length === 0) boxVoti.appendChild(creaElemento("p", "tenue", "Nessun voto inserito."));
  for (const p of voti) {
    const dettaglio = p.materie.join(" + ") + (p.nota ? ` · ${p.nota}` : "");
    boxVoti.appendChild(creaVoceElenco(
      `${formattaData(p.data)} · Voto ${formattaNumero(p.voto)}`, dettaglio,
      () => avviaModifica("prove", p.id),
      () => eliminaVoce("prove", p.id, "Eliminare questo voto?",
                        `Voto ${formattaNumero(p.voto)} del ${formattaData(p.data)} (${p.materie.join(" + ")}).`)));
  }

  // --- assenze, dalla più recente: solo data e ore ---
  const assenze = [...personali.assenze].sort((a, b) => b.data.localeCompare(a.data));
  const boxAssenze = document.getElementById("elenco-assenze");
  boxAssenze.replaceChildren();
  if (assenze.length === 0) boxAssenze.appendChild(creaElemento("p", "tenue", "Nessuna assenza inserita."));
  for (const a of assenze) {
    boxAssenze.appendChild(creaVoceElenco(
      `${formattaData(a.data)} · ${a.ore} h`, null,
      () => avviaModifica("assenze", a.id),
      () => eliminaVoce("assenze", a.id, "Eliminare questa assenza?",
                        `${a.ore} h di assenza del ${formattaData(a.data)}.`)));
  }
}

function creaVoceElenco(titolo, dettaglio, alClicModifica, alClicElimina) {
  const voce = creaElemento("div", "voce");
  const testi = creaElemento("div", "voce-testi");
  testi.appendChild(creaElemento("div", null, titolo));
  if (dettaglio) testi.appendChild(creaElemento("div", "tenue piccolo", dettaglio));

  const pulsanti = creaElemento("div", "voce-pulsanti");
  const mod = creaElemento("button", "modifica", "Modifica");
  mod.type = "button";
  mod.addEventListener("click", alClicModifica);
  const el = creaElemento("button", "elimina", "Elimina");
  el.type = "button";
  el.addEventListener("click", alClicElimina);
  pulsanti.append(mod, el);

  voce.append(testi, pulsanti);
  return voce;
}

// tipo = "prove" oppure "assenze"
async function eliminaVoce(tipo, id, titolo, testo) {
  const ok = await chiediConferma(titolo, testo + " L'operazione non si può annullare.", "Elimina", true);
  if (!ok) return;
  personali[tipo] = personali[tipo].filter(x => x.id !== id);   // tengo tutti tranne quello
  aggiornaDati();
}

// =====================================================================
//  7b. CALENDARIO DEL CORSO: informazioni e importazione del PDF
// =====================================================================

function disegnaSezioneCalendario() {
  const c = modello.corso.calendario;
  const ore = modello.materie.reduce((t, m) => t + m.ore, 0);
  const fonte = corsoCondiviso ? "condiviso" : "dal file dell'app (non ancora condiviso)";
  document.getElementById("calendario-info").textContent =
    `Revisione ${c.revisione} del ${formattaData(c.data)} · ${modello.materie.length} materie · ${ore} h · ${fonte}`;

  document.getElementById("calendario-importa-etichetta").hidden = !amministratoreCorso;
  document.getElementById("calendario-modello").hidden = !amministratoreCorso;

  // Prima pubblicazione: mostro l'ID utente, che serve nelle regole di Firestore,
  // in un riquadro su una riga e con un pulsante per copiarlo senza errori
  const setup = document.getElementById("calendario-setup");
  const io = utenteCorrente();
  setup.hidden = !!corsoCondiviso || !io;
  if (!corsoCondiviso && io) {
    const id = creaElemento("code", "id-utente", io.uid);
    const copia = creaElemento("button", "copia-id", "Copia ID");
    copia.type = "button";
    copia.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(io.uid);
        copia.textContent = "Copiato ✓";
      } catch {
        copia.textContent = "Selezionalo a mano";
      }
    });
    const riga = creaElemento("span", "riga-id");
    riga.append(id, copia);
    setup.replaceChildren(
      document.createTextNode("Il calendario non è ancora condiviso. Importando il PDF lo pubblichi per tutti. " +
        "Il tuo ID utente (serve nelle regole di Firestore):"),
      riga
    );
  }
}

document.getElementById("calendario-importa").addEventListener("change", async evento => {
  const file = evento.target.files[0];
  evento.target.value = "";                      // permette di riscegliere lo stesso file
  if (!file) return;

  const stato = document.getElementById("calendario-stato");
  stato.hidden = false;
  stato.textContent = "Lettura del PDF in corso…";
  document.getElementById("anteprima-calendario").hidden = true;

  try {
    const pagine = await leggiTestoPdf(file);
    const analisi = analizzaCalendario(pagine);
    if (!analisi.ok) {
      stato.hidden = true;
      const righe = analisi.errore.split("\n");
      const testo = righe.slice(0, 6).join("\n") + (righe.length > 6 ? `\n…e altri ${righe.length - 6} problemi.` : "");
      await avvisa("Calendario non importato", testo + "\nNessun dato è stato modificato.");
      return;
    }
    const revisione = revisioneDaNomeFile(file.name);
    importazioneInCorso = unisciCalendario(modello, analisi, revisione);
    stato.hidden = true;
    mostraAnteprimaCalendario(importazioneInCorso, revisione);
  } catch (errore) {
    console.error(errore);
    stato.hidden = true;
    await avvisa("Lettura non riuscita", "Il file non sembra un PDF leggibile: " + errore.message);
  }
});

// Anteprima delle modifiche, da confermare prima della pubblicazione
function mostraAnteprimaCalendario(risultato, revisioneDalNome) {
  const box = document.getElementById("anteprima-calendario");
  box.replaceChildren();
  box.hidden = false;
  const r = risultato.riepilogo, m = risultato.modifiche;

  box.appendChild(creaElemento("h3", null, "Anteprima del nuovo calendario"));

  // revisione: presa dal nome del file, correggibile
  const riga = creaElemento("div", "anteprima-revisione");
  const campoRev = document.createElement("input");
  campoRev.type = "number"; campoRev.min = "0"; campoRev.id = "anteprima-rev";
  campoRev.value = revisioneDalNome.revisione ?? (r.revisionePrima.revisione + 1);
  const campoData = document.createElement("input");
  campoData.type = "date"; campoData.id = "anteprima-data";
  campoData.value = revisioneDalNome.data ?? oggiISO();
  const l1 = creaElemento("label", null, "Revisione"); l1.appendChild(campoRev);
  const l2 = creaElemento("label", null, "Del"); l2.appendChild(campoData);
  riga.append(l1, l2);
  box.appendChild(riga);
  if (revisioneDalNome.revisione === null) {
    box.appendChild(creaElemento("p", "nota", "Non ho trovato \"rev … del …\" nel nome del file: controlla revisione e data."));
  }

  // riepilogo numerico
  const tabella = document.createElement("table");
  const righeTab = [
    ["Periodo del PDF", `${formattaData(r.periodo[0])} – ${formattaData(r.periodo[1])}`],
    ["Lezioni lette", `${r.lezioni} (ore progressive verificate)`],
    ["Ore totali", r.orePrima === r.oreDopo ? `${r.oreDopo} h (invariate)` : `${r.orePrima} h → ${r.oreDopo} h`],
    ["Materie invariate", m.invariate]
  ];
  for (const [a, b] of righeTab) {
    const tr = document.createElement("tr");
    tr.append(creaElemento("td", "tenue", a), creaElemento("td", "numero", b));
    tabella.appendChild(tr);
  }
  box.appendChild(tabella);

  // elenchi delle modifiche
  const elenco = (titolo, voci, classe = "") => {
    if (voci.length === 0) return;
    box.appendChild(creaElemento("h4", classe, `${titolo} (${voci.length})`));
    const ul = document.createElement("ul");
    for (const v of voci) ul.appendChild(creaElemento("li", null, v));
    box.appendChild(ul);
  };
  elenco("Materie cambiate", m.cambiate.map(c => `${c.uf} ${c.nome}: ${c.dettagli.join(", ")}`));
  elenco("Materie nuove", m.nuove.map(n => `${n.uf} ${n.nome} · ${n.ore} h · ${n.anno}° anno`));
  elenco("Moduli nuovi (nome provvisorio, da rinominare)", m.moduliNuovi.map(c => `Modulo ${c}`));
  elenco("Non più presenti nel calendario (restano con 0 h)", m.scomparse.map(s => {
    const voti = personali.prove.filter(p => p.materie.includes(s.uf)).length;
    return `${s.uf} ${s.nome}` + (voti ? ` — attenzione: hai ${voti} voti su questa materia` : "");
  }), "rosso-testo");
  if (!m.cambiate.length && !m.nuove.length && !m.scomparse.length) {
    box.appendChild(creaElemento("p", "info buona", "Nessuna differenza nelle materie rispetto al calendario attuale."));
  }

  // pulsanti
  const pulsanti = creaElemento("div", "anteprima-pulsanti");
  const annulla = creaElemento("button", null, "Annulla");
  annulla.type = "button";
  annulla.addEventListener("click", () => { importazioneInCorso = null; box.hidden = true; });
  const pubblica = creaElemento("button", "primario", corsoCondiviso ? "Pubblica per tutti" : "Pubblica il calendario condiviso");
  pubblica.type = "button";
  pubblica.addEventListener("click", () => pubblicaCalendario(pubblica));
  pulsanti.append(annulla, pubblica);
  box.appendChild(pulsanti);
  box.scrollIntoView({ behavior: "smooth", block: "start" });
}

// --- Modifiche a mano del modello (nomi dei moduli, "valutata", note, regole…) ---
// 1. "Scarica modello" → file JSON con il calendario attuale
// 2. lo modifichi in VS Code
// 3. "Pubblica modello da file JSON" → diventa il calendario condiviso

document.getElementById("modello-scarica").addEventListener("click", () => {
  const c = modello.corso.calendario;
  const blob = new Blob([JSON.stringify(modello, null, 2)], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `modello-corso-${ID_CORSO}-rev${c.revisione}.json`;
  link.click();
  URL.revokeObjectURL(link.href);
});

document.getElementById("modello-carica").addEventListener("change", async evento => {
  const file = evento.target.files[0];
  evento.target.value = "";
  if (!file) return;
  let nuovo;
  try {
    nuovo = JSON.parse(await file.text());
    if (nuovo.formato !== "app-voti-assenze/modello-corso" || !Array.isArray(nuovo.materie) ||
        !Array.isArray(nuovo.moduli) || !Array.isArray(nuovo.lezioni) || !nuovo.regole) {
      throw new Error("non è un modello del corso (mancano formato, materie, moduli, lezioni o regole).");
    }
    // ogni materia deve appartenere a un modulo esistente
    const codici = new Set(nuovo.moduli.map(m => m.codice));
    const orfane = nuovo.materie.filter(m => !codici.has(m.modulo)).map(m => m.uf);
    if (orfane.length) throw new Error(`le materie ${orfane.join(", ")} hanno un modulo che non esiste.`);
  } catch (errore) {
    return avvisa("File non valido", "Il file " + errore.message);
  }
  const ore = nuovo.materie.reduce((t, m) => t + m.ore, 0);
  const ok = await chiediConferma("Pubblicare questo modello?",
    `Revisione ${nuovo.corso.calendario.revisione} · ${nuovo.moduli.length} moduli · ${nuovo.materie.length} materie · ${ore} h. ` +
    `Sostituirà il calendario condiviso per tutti.`, "Pubblica", true);
  if (!ok) return;
  try {
    const io = utenteCorrente();
    await pubblicaCorso(ID_CORSO, nuovo, (corsoCondiviso && corsoCondiviso.amministratori) || [io.uid]);
    mostraConferma("conferma-elenco", "Modello pubblicato: tutti i dispositivi lo ricevono in automatico.");
    window.scrollTo(0, 0);
  } catch (errore) {
    avvisa(errore.code === "permission-denied" ? "Non autorizzato" : "Pubblicazione non riuscita",
           errore.code === "permission-denied" ? "Solo l'amministratore del corso può pubblicare il calendario." : errore.message);
  }
});

async function pubblicaCalendario(pulsante) {
  if (!importazioneInCorso) return;
  const nuovo = importazioneInCorso.modello;
  const rev = Number(document.getElementById("anteprima-rev").value);
  const data = document.getElementById("anteprima-data").value;
  if (!Number.isInteger(rev) || rev < 0 || !data) {
    return avvisa("Revisione mancante", "Inserisci numero e data della revisione.");
  }
  nuovo.corso.calendario = { revisione: rev, data };

  const io = utenteCorrente();
  const amministratori = (corsoCondiviso && corsoCondiviso.amministratori) || [io.uid];
  pulsante.disabled = true;
  pulsante.textContent = "Pubblicazione…";
  try {
    await pubblicaCorso(ID_CORSO, nuovo, amministratori);
    importazioneInCorso = null;
    document.getElementById("anteprima-calendario").hidden = true;
    mostraConferma("conferma-elenco", `Calendario rev. ${rev} pubblicato: tutti i dispositivi lo ricevono in automatico.`);
    window.scrollTo(0, 0);
  } catch (errore) {
    console.error(errore);
    pulsante.disabled = false;
    pulsante.textContent = "Riprova";
    if (errore.code === "permission-denied") {
      avvisa("Non autorizzato", "Solo l'amministratore del corso può pubblicare il calendario. Controlla le regole di Firestore.");
    } else {
      avvisa("Pubblicazione non riuscita", errore.message);
    }
  }
}

document.getElementById("esporta").addEventListener("click", () => esportaBackup(personali));

document.getElementById("importa").addEventListener("change", async (evento) => {
  const file = evento.target.files[0];
  if (!file) return;
  try {
    const dati = leggiBackup(await file.text());
    const msg = `Il backup contiene ${dati.prove.length} voti e ${dati.assenze.length} assenze. ` +
                `Prenderà il posto dei dati attuali (${personali.prove.length} voti, ${personali.assenze.length} assenze).`;
    if (await chiediConferma("Importare il backup?", msg, "Importa", true)) {
      personali = dati;
      aggiornaDati();
    }
  } catch (errore) {
    avvisa("Importazione non riuscita", errore.message);
  }
  evento.target.value = "";   // permette di reimportare lo stesso file
});


// =====================================================================
//  9. FINESTRE DI CONFERMA E DI AVVISO DELL'APP
// =====================================================================
//  Al posto di confirm() e alert() del browser, che mostrano sempre in cima
//  l'indirizzo del sito, uso un <dialog> dell'HTML con testi e pulsanti miei.
//
//  chiediConferma restituisce una Promise: con "await" aspetto la scelta,
//  e ottengo true (pulsante di conferma) oppure false (Annulla).

function chiediConferma(titolo, testo, etichettaOk = "Conferma", pericolosa = false) {
  return apriFinestra(titolo, testo, etichettaOk, pericolosa, true);
}

function avvisa(titolo, testo) {
  return apriFinestra(titolo, testo, "OK", false, false);
}

function apriFinestra(titolo, testo, etichettaOk, pericolosa, conAnnulla) {
  const finestra = document.getElementById("finestra");
  document.getElementById("finestra-titolo").textContent = titolo;
  document.getElementById("finestra-testo").textContent = testo;
  const ok = document.getElementById("finestra-ok");
  const annulla = document.getElementById("finestra-annulla");
  ok.textContent = etichettaOk;
  ok.className = pericolosa ? "pericolo" : "primario";
  annulla.hidden = !conAnnulla;

  return new Promise(risolvi => {
    // quando la finestra si chiude, il suo returnValue dice quale pulsante è stato premuto
    finestra.addEventListener("close", () => risolvi(finestra.returnValue === "ok"), { once: true });
    finestra.returnValue = "";
    finestra.showModal();
    ok.focus();
  });
}


// =====================================================================
//  10. FUNZIONI DI UTILITÀ
// =====================================================================

// Crea un elemento HTML con classe e testo opzionali (testo sempre sicuro)
function creaElemento(tag, classe, testo) {
  const el = document.createElement(tag);
  if (classe) el.className = classe;
  if (testo !== undefined && testo !== null) el.textContent = testo;
  return el;
}

function trovaMateria(uf) {
  return modello.materie.find(m => m.uf === uf);
}

// Data di oggi nel formato "2026-12-12" (ora locale, non UTC)
function oggiISO() {
  const d = new Date();
  const mese = String(d.getMonth() + 1).padStart(2, "0");    // i mesi partono da 0!
  const giorno = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mese}-${giorno}`;
}

// "2026-11-10" → "10/11/2026"
function formattaData(iso) {
  const [anno, mese, giorno] = iso.split("-");
  return `${giorno}/${mese}/${anno}`;
}

// "2026-11-10" → "10/11/26" (per l'asse del grafico)
function formattaDataBreve(iso) {
  const [anno, mese, giorno] = iso.split("-");
  return `${giorno}/${mese}/${anno.slice(2)}`;
}

// 58.5 → "58,5"   360 → "360"
function formattaNumero(n) {
  return n.toLocaleString("it-IT", { maximumFractionDigits: 1 });
}


// =====================================================================
//  11. APP INSTALLABILE (PWA)
// =====================================================================

// Registro il service worker (sw.js), che permette installazione e uso offline.
// "serviceWorker in navigator" controlla che il browser lo supporti.
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(errore =>
    console.warn("Service worker non registrato:", errore));
}

// Quando il browser dice che l'app si può installare, mostro il pulsante "Installa app".
// (Il browser ha anche la sua voce di menu: questo pulsante è solo una scorciatoia.)
let richiestaInstallazione = null;
window.addEventListener("beforeinstallprompt", evento => {
  evento.preventDefault();                 // non mostrare subito il banner del browser
  richiestaInstallazione = evento;
  document.getElementById("installa").hidden = false;
});
document.getElementById("installa").addEventListener("click", async () => {
  if (!richiestaInstallazione) return;
  richiestaInstallazione.prompt();         // finestra di installazione del browser
  await richiestaInstallazione.userChoice;
  richiestaInstallazione = null;
  document.getElementById("installa").hidden = true;
});
window.addEventListener("appinstalled", () => {
  document.getElementById("installa").hidden = true;
});


// =====================================================================
avvia();
