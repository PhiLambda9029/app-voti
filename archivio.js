// =====================================================================
//  archivio.js — dove vengono salvati i TUOI dati (prove e assenze)
// =====================================================================
//
//  Ora i dati stanno su Firebase:
//   - Authentication: il login con Google, che ti dà un identificativo (uid);
//   - Firestore: il database. Ogni utente ha UN documento "utenti/{uid}"
//     che contiene { prove: [...], assenze: [...] }.
//
//  Le funzioni Firebase arrivano da librerie/firebase-sdk.js, che le mette
//  tutte dentro l'oggetto FB (es. FB.setDoc, FB.onSnapshot…).
//
//  Cache offline: Firestore tiene una copia dei dati sul dispositivo.
//  Senza internet puoi comunque consultare e modificare; le modifiche
//  vengono inviate appena torna la connessione.
//
//  Il resto dell'app (app.js) non sa niente di Firebase: chiama solo
//  le funzioni qui sotto.
// =====================================================================

let fbApp = null, fbAuth = null, fbDb = null;
let interrompiAscolto = null;        // funzione per smettere di ascoltare il documento
let interrompiAscoltoCorso = null;   // idem, per il calendario condiviso

// Nome con cui la versione precedente salvava i dati nel browser
const CHIAVE_LOCALE = "voti-assenze/dati-personali/v1";
const CHIAVE_MIGRATO = "voti-assenze/copiati-nel-cloud";

function datiPersonaliVuoti() {
  return { prove: [], assenze: [] };
}

// Crea un identificativo unico per ogni prova o assenza
function nuovoId() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return Date.now().toString(36) + Math.random().toString(36).slice(2);
}


// ---------------------------------------------------------------------
//  Avvio e login
// ---------------------------------------------------------------------

function inizializzaArchivio() {
  fbApp = FB.initializeApp(firebaseConfig);
  fbAuth = FB.getAuth(fbApp);
  FB.setPersistence(fbAuth, FB.browserLocalPersistence);   // resta collegato anche chiudendo il browser

  // Database con cache sul dispositivo, condivisa tra più schede aperte
  fbDb = FB.initializeFirestore(fbApp, {
    localCache: FB.persistentLocalCache({ tabManager: FB.persistentMultipleTabManager() })
  });
}

// Chiama "callback(utente)" ogni volta che il login cambia:
// utente = { uid, nome, email } oppure null se nessuno è collegato.
function osservaUtente(callback) {
  FB.onAuthStateChanged(fbAuth, u => {
    callback(u ? { uid: u.uid, nome: u.displayName, email: u.email } : null);
  });
}

// Apre la finestra di Google per scegliere l'account
async function accedi() {
  const provider = new FB.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });   // chiede sempre quale account usare
  await FB.signInWithPopup(fbAuth, provider);
}

async function esci() {
  if (interrompiAscolto) { interrompiAscolto(); interrompiAscolto = null; }
  if (interrompiAscoltoCorso) { interrompiAscoltoCorso(); interrompiAscoltoCorso = null; }
  await FB.signOut(fbAuth);
}


// ---------------------------------------------------------------------
//  Lettura e scrittura dei dati
// ---------------------------------------------------------------------

function documentoUtente() {
  return FB.doc(fbDb, "utenti", fbAuth.currentUser.uid);
}

// Ascolta il documento dell'utente: "callback" viene chiamata subito con i
// dati attuali e poi ogni volta che cambiano (anche da un altro dispositivo).
// stato = { inSospeso: true } se ci sono modifiche non ancora arrivate al server.
function ascoltaDatiPersonali(callback) {
  if (interrompiAscolto) interrompiAscolto();
  interrompiAscolto = FB.onSnapshot(documentoUtente(), { includeMetadataChanges: true }, istantanea => {
    const d = istantanea.exists() ? istantanea.data() : {};
    callback(
      { prove: d.prove ?? [], assenze: d.assenze ?? [] },
      { esiste: istantanea.exists(), inSospeso: istantanea.metadata.hasPendingWrites, daCache: istantanea.metadata.fromCache }
    );
  }, errore => {
    console.error("Errore nella lettura dei dati:", errore);
    avvisa("Dati non disponibili", "Non riesco a leggere i tuoi dati: " + errore.message);
  });
}

// Salva tutto il documento. Restituisce una Promise: con await si aspetta
// la conferma del server (ma la cache locale si aggiorna subito).
function salvaDatiPersonali(dati) {
  return FB.setDoc(documentoUtente(), {
    prove: dati.prove,
    assenze: dati.assenze,
    aggiornato: new Date().toISOString()
  });
}


// ---------------------------------------------------------------------
//  Calendario condiviso del corso
// ---------------------------------------------------------------------
//  Documento "corsi/{idCorso}": contiene il modello del corso (materie,
//  lezioni, regole…) più l'elenco degli amministratori. Lo leggono tutti gli
//  utenti collegati; lo modifica solo l'amministratore (regole di Firestore).

function utenteCorrente() {
  const u = fbAuth.currentUser;
  return u ? { uid: u.uid, email: u.email } : null;
}

// "callback" riceve i dati del corso, oppure null se il documento non esiste ancora
function ascoltaCorso(idCorso, callback) {
  if (interrompiAscoltoCorso) interrompiAscoltoCorso();
  interrompiAscoltoCorso = FB.onSnapshot(FB.doc(fbDb, "corsi", idCorso), istantanea => {
    callback(istantanea.exists() ? istantanea.data() : null);
  }, errore => {
    console.warn("Calendario condiviso non leggibile:", errore);
    callback(null, errore);
  });
}

// Pubblica il nuovo modello del corso per tutti
async function pubblicaCorso(idCorso, modelloCorso, amministratori) {
  // JSON.parse(JSON.stringify(...)) toglie eventuali valori "undefined",
  // che Firestore non accetta
  const pulito = JSON.parse(JSON.stringify(modelloCorso));
  delete pulito.amministratori;
  delete pulito.aggiornato;
  await FB.setDoc(FB.doc(fbDb, "corsi", idCorso), {
    ...pulito,
    amministratori,
    aggiornato: new Date().toISOString()
  });
}


// ---------------------------------------------------------------------
//  Dati della versione precedente (salvati solo nel browser)
// ---------------------------------------------------------------------

// Restituisce i dati salvati nel browser dalla versione senza login,
// oppure null se non ce ne sono o sono già stati copiati.
function datiLocaliDaCopiare() {
  try {
    if (localStorage.getItem(CHIAVE_MIGRATO)) return null;
    const testo = localStorage.getItem(CHIAVE_LOCALE);
    if (!testo) return null;
    const d = JSON.parse(testo);
    const dati = { prove: d.prove ?? [], assenze: d.assenze ?? [] };
    return (dati.prove.length + dati.assenze.length) > 0 ? dati : null;
  } catch {
    return null;
  }
}

// Segna i dati locali come già copiati (non li cancello: restano come scorta)
function segnaDatiLocaliCopiati() {
  localStorage.setItem(CHIAVE_MIGRATO, new Date().toISOString());
}


// ---------------------------------------------------------------------
//  Backup (invariato)
// ---------------------------------------------------------------------

function esportaBackup(dati) {
  const oggi = new Date().toISOString().slice(0, 10);
  const contenuto = {
    formato: "app-voti-assenze/backup",
    versione: 1,
    esportato: new Date().toISOString(),
    prove: dati.prove,
    assenze: dati.assenze
  };
  const blob = new Blob([JSON.stringify(contenuto, null, 2)], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `backup-voti-assenze-${oggi}.json`;
  link.click();
  URL.revokeObjectURL(link.href);
}

function leggiBackup(testo) {
  const dati = JSON.parse(testo);
  if (dati.formato !== "app-voti-assenze/backup") {
    throw new Error("Questo file non è un backup dell'app.");
  }
  if (!Array.isArray(dati.prove) || !Array.isArray(dati.assenze)) {
    throw new Error("Il backup è incompleto.");
  }
  return { prove: dati.prove, assenze: dati.assenze };
}
