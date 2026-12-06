// Foto instantanea de las metricas del replica set rs0.
// Muestra: estado de nodos, replication lag (optime y medido con una sonda),
// transacciones confirmadas/abortadas, TTL expirados y conexiones.
// Con autenticacion activa necesita MONGO_MONITOR_PASSWORD (usuario "monitor").

const HOSTS = ["mongo1:27017", "mongo2:27018", "mongo3:27019"];
const DB_METRICAS = "farmacia_metricas";
const n = (v) => Number(v || 0);

const conexiones = {};
function conectar(host) {
  if (!conexiones[host]) {
    const pwd = process.env.MONGO_MONITOR_PASSWORD;
    const cred = pwd ? "monitor:" + encodeURIComponent(pwd) + "@" : "";
    const extra = pwd ? "&authSource=admin" : "";
    conexiones[host] = new Mongo(
      "mongodb://" + cred + host +
      "/?directConnection=true&serverSelectionTimeoutMS=2000&connectTimeoutMS=2000" + extra
    );
  }
  return conexiones[host];
}
const admin = (host) => conectar(host).getDB("admin");

// ---- estado del replica set (se prueba cada nodo hasta que uno responda)
let estado = null;
for (const h of HOSTS) {
  try {
    const s = admin(h).runCommand({ replSetGetStatus: 1 });
    if (s.ok) { estado = s; break; }
  } catch (e) { /* nodo caido o sin permisos: probar el siguiente */ }
}
if (!estado) {
  print("No se pudo leer el estado del replica set (nodos caidos o credenciales incorrectas).");
  quit(1);
}
const primario = estado.members.find((m) => m.stateStr === "PRIMARY");

print("\n=== 1. ESTADO DE LOS NODOS ===");
estado.members.forEach((m) => {
  let lag = "-";
  if (primario && m.stateStr !== "PRIMARY" && m.optimeDate && primario.optimeDate) {
    lag = (primario.optimeDate - m.optimeDate) / 1000 + " s";
  }
  print(m.name.padEnd(14) + m.stateStr.padEnd(12) +
        "health=" + m.health + "  uptime=" + n(m.uptime) + "s  lag(optime)=" + lag);
});
print("(lag por optime tiene resolucion de 1 segundo; ver la medicion de abajo)");

// ---- lag medido con una sonda: escribe en el primary y espera verla en cada secundario
print("\n=== 2. REPLICATION LAG MEDIDO (ms) ===");
if (!primario) {
  print("No hay PRIMARY en este momento: no se puede medir.");
} else {
  const colP = conectar(primario.name).getDB(DB_METRICAS).getCollection("lag_probe");
  const id = new ObjectId();
  colP.insertOne({ _id: id, t: new Date() }, { writeConcern: { w: 1 } });
  const t0 = Date.now();
  estado.members.filter((m) => m.stateStr === "SECONDARY").forEach((m) => {
    const cs = conectar(m.name);
    try { cs.setReadPref("secondaryPreferred"); } catch (e) {}
    const colS = cs.getDB(DB_METRICAS).getCollection("lag_probe");
    let visto = null;
    while (Date.now() - t0 < 5000) {
      let doc = null;
      try { doc = colS.findOne({ _id: id }); } catch (e) {}
      if (doc) { visto = Date.now() - t0; break; }
      sleep(2);
    }
    print(m.name.padEnd(14) + (visto === null ? "no se replico en 5 s" : visto + " ms"));
  });
  colP.deleteOne({ _id: id });
}

// ---- transacciones, TTL, conexiones por nodo
print("\n=== 3. TRANSACCIONES, TTL Y CONEXIONES (por nodo) ===");
let totIni = 0, totCom = 0, totAbo = 0, totTtl = 0;
estado.members.filter((m) => m.health === 1).forEach((m) => {
  try {
    const ss = admin(m.name).runCommand({ serverStatus: 1 });
    const tx = ss.transactions || {};
    const ttl = (ss.metrics && ss.metrics.ttl) || {};
    totIni += n(tx.totalStarted); totCom += n(tx.totalCommitted);
    totAbo += n(tx.totalAborted); totTtl += n(ttl.deletedDocuments);
    print(m.name.padEnd(14) + "tx iniciadas=" + n(tx.totalStarted) +
          "  confirmadas=" + n(tx.totalCommitted) + "  abortadas=" + n(tx.totalAborted) +
          "  TTL borrados=" + n(ttl.deletedDocuments) +
          "  conexiones=" + n(ss.connections && ss.connections.current));
  } catch (e) {
    print(m.name.padEnd(14) + "sin acceso a serverStatus: " + e.message);
  }
});
print("TOTAL  tx iniciadas=" + totIni + "  confirmadas=" + totCom + "  abortadas=" + totAbo +
      "  TTL expirados=" + totTtl);
if (totIni > 0) {
  print("Tasa de aborto: " + (100 * totAbo / totIni).toFixed(1) + " %");
}
print("(los contadores empiezan en 0 cada vez que un nodo se reinicia)");
