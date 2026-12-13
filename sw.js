// =====================================================================
//  sw.js — il "service worker": rende l'app installabile e usabile offline
// =====================================================================
//
//  Il service worker è un piccolo programma che il browser tiene attivo
//  in sottofondo, tra l'app e la rete. Ogni volta che l'app chiede un file
//  (index.html, app.js, il JSON del corso…) la richiesta passa da qui.
//
//  Strategia scelta: "prima la rete, poi la copia salvata".
//   - Con internet: scarico sempre il file aggiornato e ne salvo una copia.
//     → quando pubblichi una nuova versione su GitHub, l'app la usa
//       alla prima apertura, senza Ctrl+F5 e senza cambiare niente qui.
//   - Senza internet (o rete lentissima): uso la copia salvata.
//     → l'app si apre lo stesso; i dati li gestisce la cache di Firebase.
//
//  Le richieste verso Google/Firebase (login e database) non passano
//  da qui: le gestisce già la libreria Firebase.
// =====================================================================

const NOME_CACHE = "registro-its";

// File salvati subito alla prima apertura, così l'app funziona offline da subito
const FILE_APP = [
  "./",
  "./index.html",
  "./style.css",
  "./app.js",
  "./calcoli.js",
  "./archivio.js",
  "./importa-calendario.js",
  "./firebase-config.js",
  "./modello-corso-irs-2026-2028.json",
  "./manifest.webmanifest",
  "./librerie/chart.umd.js",
  "./librerie/firebase-sdk.js",
  "./icone/icona-192.png",
  "./icone/icona-512.png"
];

// Dopo quanti millisecondi, se la rete non risponde, uso la copia salvata
const ATTESA_MASSIMA_RETE = 4000;

// Installazione: salvo tutti i file dell'app
self.addEventListener("install", evento => {
  evento.waitUntil(
    caches.open(NOME_CACHE).then(cache => cache.addAll(FILE_APP))
  );
  self.skipWaiting();            // la nuova versione del service worker parte subito
});

self.addEventListener("activate", evento => {
  evento.waitUntil(self.clients.claim());   // prende il controllo delle pagine già aperte
});

// Ogni richiesta di file
self.addEventListener("fetch", evento => {
  const richiesta = evento.request;
  const url = new URL(richiesta.url);

  // Solo letture (GET) di file di questo sito; tutto il resto passa senza toccarlo
  if (richiesta.method !== "GET" || url.origin !== self.location.origin) return;

  evento.respondWith(primaLaRete(richiesta));
});

async function primaLaRete(richiesta) {
  const cache = await caches.open(NOME_CACHE);
  const copiaDisponibile = await cache.match(richiesta, { ignoreSearch: true });
  try {
    // "no-cache" = chiedi sempre al server se il file è cambiato
    // (se non è cambiato, il server risponde in pochi byte)
    const download = fetch(richiesta, { cache: "no-cache" });
    // Il limite di tempo vale solo se ho una copia di riserva; altrimenti aspetto la rete
    const risposta = copiaDisponibile ? await conLimiteDiTempo(download, ATTESA_MASSIMA_RETE) : await download;
    if (risposta.ok) cache.put(richiesta, risposta.clone());   // aggiorno la copia salvata
    return risposta;
  } catch {
    // Rete assente o troppo lenta: uso la copia salvata
    const copia = await cache.match(richiesta, { ignoreSearch: true });
    if (copia) return copia;
    // Se è una pagina e non ho la copia esatta, restituisco la pagina principale
    if (richiesta.mode === "navigate") return cache.match("./index.html");
    return new Response("Offline", { status: 503 });
  }
}

// Fa fallire una promessa se non arriva entro "ms" millisecondi
function conLimiteDiTempo(promessa, ms) {
  return new Promise((risolvi, rifiuta) => {
    const timer = setTimeout(() => rifiuta(new Error("Tempo scaduto")), ms);
    promessa.then(r => { clearTimeout(timer); risolvi(r); }, e => { clearTimeout(timer); rifiuta(e); });
  });
}
