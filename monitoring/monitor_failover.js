// Monitor de failover. Escribe un "latido" cada 200 ms en farmacia_metricas.heartbeats
// (con TTL) y observa el estado del replica set. Mientras corre, tumbas el PRIMARY
// desde otra terminal (docker stop mongo1) y luego lo levantas (docker start mongo1).
// Mide: deteccion, eleccion de nuevo primary, indisponibilidad de escritura,
// recuperacion del nodo, latencia (media/p95) y escrituras confirmadas/fallidas.
// Ejecutarlo en un nodo DISTINTO del que se va a tumbar (ver monitoring/README.md).
//
// Variables opcionales: DURACION_S (por defecto 90), MONGO_MONITOR_PASSWORD (si hay auth).

const DURACION_S = Number(process.env.DURACION_S || 90);
const INTERVALO_MS = 200;
const TTL_SEGUNDOS = 120;
const HOSTS = ["mongo1:27017", "mongo2:27018", "mongo3:27019"];

const pwd = process.env.MONGO_MONITOR_PASSWORD;
const cred = pwd ? "monitor:" + encodeURIComponent(pwd) + "@" : "";
const extraAuth = pwd ? "&authSource=admin" : "";

// Conexion "de aplicacion": sin reintentos y con timeouts cortos, para ver el corte.
const app = new Mongo(
  "mongodb://" + cred + "mongo1:27017,mongo2:27018,mongo3:27019/" +
  "?replicaSet=rs0&retryWrites=false&serverSelectionTimeoutMS=1000" +
  "&connectTimeoutMS=1000&socketTimeoutMS=3000" + extraAuth
);
const hb = app.getDB("farmacia_metricas").getCollection("heartbeats");
try {
  hb.createIndex({ creado: 1 }, { expireAfterSeconds: TTL_SEGUNDOS, name: "ttl_heartbeats" });
} catch (e) {
  print("Aviso: no se pudo crear el indice TTL: " + e.message);
}

// Conexiones directas a cada nodo, solo para leer el estado.
const directas = {};
function directa(host) {
  if (!directas[host]) {
    directas[host] = new Mongo(
      "mongodb://" + cred + host +
      "/?directConnection=true&serverSelectionTimeoutMS=1000&connectTimeoutMS=1000" + extraAuth
    );
  }
  return directas[host];
}
let ultimoBueno = HOSTS[0];
function estadoCluster() {
  const orden = [ultimoBueno].concat(HOSTS.filter((h) => h !== ultimoBueno));
  for (const h of orden) {
    try {
      const s = directa(h).getDB("admin").runCommand({ replSetGetStatus: 1 });
      if (s.ok) { ultimoBueno = h; return s; }
    } catch (e) { /* nodo caido: probar otro */ }
  }
  return null;
}

const inicio = Date.now();
const seg = (t) => ((t - inicio) / 1000).toFixed(1) + " s";
const dur = (a, b) => (a && b) ? ((b - a) / 1000).toFixed(2) + " s" : "n/d";
function log(msg) { print("[" + seg(Date.now()).padStart(7) + "] " + msg); }

let primarioInicial = null;
let tFallo = null, tDeteccion = null, tNuevoPrimary = null, tRestablecido = null, tRecuperado = null;
let nuevoPrimary = null;
let ok = 0, fallidas = 0, seq = 0;
const latencias = [];

log("Monitor iniciado (" + DURACION_S + " s). Tumba el PRIMARY cuando quieras.");

while (Date.now() - inicio < DURACION_S * 1000) {
  // 1) escritura de latido con majority (si no hay mayoria, falla)
  const t = Date.now();
  try {
    hb.insertOne({ seq: ++seq, creado: new Date() },
                 { writeConcern: { w: "majority", wtimeout: 2000 } });
    latencias.push(Date.now() - t);
    ok++;
    if (tFallo && !tRestablecido) {
      tRestablecido = Date.now();
      log("Escrituras RESTABLECIDAS.");
    }
  } catch (e) {
    fallidas++;
    if (!tFallo) {
      tFallo = Date.now();
      log("Primera escritura FALLIDA (inicio de la caida): " + String(e.message).slice(0, 80));
    }
  }

  // 2) estado del cluster
  const s = estadoCluster();
  if (s) {
    const prim = s.members.find((m) => m.stateStr === "PRIMARY");
    if (!primarioInicial && prim) {
      primarioInicial = prim.name;
      log("PRIMARY inicial: " + primarioInicial);
    }
    if (primarioInicial) {
      const viejo = s.members.find((m) => m.name === primarioInicial);
      if (tFallo && !tDeteccion && viejo && (viejo.health === 0 || viejo.stateStr !== "PRIMARY")) {
        tDeteccion = Date.now();
        log("Fallo DETECTADO: " + primarioInicial + " figura como " + viejo.stateStr + " (health=" + viejo.health + ").");
      }
      if (tFallo && !tNuevoPrimary && prim && prim.name !== primarioInicial) {
        tNuevoPrimary = Date.now();
        nuevoPrimary = prim.name;
        if (!tDeteccion) tDeteccion = tNuevoPrimary;
        log("Nuevo PRIMARY elegido: " + nuevoPrimary);
      }
      if (tNuevoPrimary && !tRecuperado && viejo && viejo.health === 1 && viejo.stateStr === "SECONDARY") {
        tRecuperado = Date.now();
        log("Nodo " + primarioInicial + " RECUPERADO y sincronizado como SECONDARY.");
      }
    }
  }
  sleep(INTERVALO_MS);
}

// ---- resumen
latencias.sort((a, b) => a - b);
const media = latencias.length ? (latencias.reduce((a, b) => a + b, 0) / latencias.length) : 0;
const p95 = latencias.length ? latencias[Math.min(latencias.length - 1, Math.floor(latencias.length * 0.95))] : 0;

print("\n================ RESUMEN ================");
print("PRIMARY inicial:                 " + (primarioInicial || "n/d"));
print("Nuevo PRIMARY:                   " + (nuevoPrimary || "no hubo failover"));
print("Tiempo de deteccion:             " + dur(tFallo, tDeteccion));
print("Tiempo hasta nuevo PRIMARY:      " + dur(tFallo, tNuevoPrimary));
print("Indisponibilidad de escritura:   " + dur(tFallo, tRestablecido) + "  (= failover total visto por el cliente)");
print("Recuperacion del nodo caido:     " + (tRecuperado ? "si (" + seg(tRecuperado) + ")" : "no observada (hiciste docker start?)"));
print("Escrituras confirmadas/fallidas: " + ok + " / " + fallidas);
print("Latencia de escritura:           media=" + media.toFixed(1) + " ms  p95=" + p95 + " ms");
print("Resolucion: ~200 ms por el intervalo de muestreo; los tiempos son aproximados.");
