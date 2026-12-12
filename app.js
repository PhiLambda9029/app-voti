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

  const c = modello.corso;
  document.getElementById("titolo-corso").textContent = c.nome;
  document.getElementById("sottotitolo").textContent =
    `${c.istituto} · ${c.biennio} · calendario rev. ${c.calendario.revisione} del ${formattaData(c.calendario.data)}`;

  preparaFormAssenza();
  preparaFormVoto();

  // Collegamento a Firebase: da qui in poi tutto dipende dal login
  inizializzaArchivio();
  osservaUtente(alCambioUtente);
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
    return;
  }

  document.getElementById("utente-email").textContent = utente.email;
  mostraVista("riepilogo");
  ascoltaDatiPersonali(alArrivoDati);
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
  document.getElementById("assenza-ore").addEventListener("input", () => mostraErrore("assenza-errore", ""));
  document.getElementById("form-assenza").addEventListener("submit", salvaAssenza);
  mostraLezioniDelGiorno();
}

// Solo un promemoria: mostra quali lezioni c'erano quel giorno secondo il calendario
function mostraLezioniDelGiorno() {
  const data = document.getElementById("assenza-data").value;
  const lezioni = modello.lezioni.filter(l => l.data === data);
  const p = document.getElementById("assenza-calendario");
  if (lezioni.length === 0) {
    p.textContent = "Nessuna lezione in calendario in questa data.";
  } else {
    const elenco = lezioni.map(l => `${l.inizio}–${l.fine} (${l.uf})`).join(", ");
    const ore = lezioni.reduce((t, l) => t + l.ore, 0);
    p.textContent = `In calendario: ${elenco} · ${ore} h`;
  }
}

function salvaAssenza(evento) {
  evento.preventDefault();            // impedisce al browser di ricaricare la pagina
  const data = document.getElementById("assenza-data").value;
  const ore = Number(document.getElementById("assenza-ore").value);

  if (!data) return mostraErrore("assenza-errore", "Scegli una data.");
  if (!Number.isInteger(ore) || ore < 1 || ore > 12) {
    return mostraErrore("assenza-errore", "Inserisci un numero di ore intero, da 1 a 12.");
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

  const select = document.getElementById("voto-modulo");
  select.replaceChildren(...modello.moduli.map(mod => {
    const opt = creaElemento("option", null, `${mod.codice} · ${mod.nome}`);
    opt.value = mod.codice;
    return opt;
  }));
  select.addEventListener("change", disegnaMaterieVoto);

  document.getElementById("form-voto").addEventListener("submit", salvaVoto);
  document.getElementById("voto-valore").addEventListener("input", () => mostraErrore("voto-errore", ""));
  document.getElementById("voto-materie").addEventListener("change", () => mostraErrore("voto-errore", ""));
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
