// Version de docker/iniciar_rs.js que funciona con autenticacion activada.
// Diferencia: detecta si el replica set ya existe con db.hello() (no pide
// credenciales) en vez de rs.status() (si las pide).
// OJO: el PRIMER rs.initiate() debe hacerse ANTES de activar la autenticacion.
const config = {
  _id: "rs0",
  members: [
    { _id: 0, host: "mongo1:27017", priority: 2 },
    { _id: 1, host: "mongo2:27018", priority: 1 },
    { _id: 2, host: "mongo3:27019", priority: 1 },
  ],
};

const hello = db.hello();
if (hello.setName) {
  print("Replica set ya iniciado: " + hello.setName);
} else {
  print("Iniciando replica set rs0...");
  printjson(rs.initiate(config));
}

try {
  rs.status().members.forEach((m) => print(m.name + " -> " + m.stateStr));
} catch (e) {
  print("(rs.status() requiere credenciales; el replica set ya esta iniciado)");
}
