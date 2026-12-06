// Crea (o actualiza) los usuarios y roles del proyecto. Es idempotente.
// Ejecutar en el nodo PRIMARY, con la autenticacion todavia apagada
// (o con la excepcion localhost si aun no existe ningun usuario).
// Las contrasenas se leen de variables de entorno (archivo .env).

const adminDb = db.getSiblingDB("admin");

if (!db.hello().isWritablePrimary) {
  print("ERROR: este nodo no es PRIMARY. Ejecuta el script en el nodo PRIMARY.");
  quit(1);
}

const usuarios = [
  // Administracion total. Solo para administrar, no para la aplicacion.
  { user: "admin_farmacia", env: "MONGO_ADMIN_PASSWORD",
    roles: [{ role: "root", db: "admin" }] },
  // Aplicacion Java (ventas y transacciones): leer y escribir solo en farmacia.
  { user: "app_ventas", env: "MONGO_APP_PASSWORD",
    roles: [{ role: "readWrite", db: "farmacia" }] },
  // MapReduce / analitica: solo lectura.
  { user: "analista", env: "MONGO_ANALISTA_PASSWORD",
    roles: [{ role: "read", db: "farmacia" }] },
  // Metricas: ver estado del cluster y escribir solo en su propia base.
  { user: "monitor", env: "MONGO_MONITOR_PASSWORD",
    roles: [{ role: "clusterMonitor", db: "admin" },
            { role: "readWrite", db: "farmacia_metricas" }] },
  // Backup y restore.
  { user: "respaldo", env: "MONGO_BACKUP_PASSWORD",
    roles: [{ role: "backup", db: "admin" }, { role: "restore", db: "admin" }] },
];

let faltan = usuarios.filter(u => !process.env[u.env]).map(u => u.env);
if (faltan.length > 0) {
  print("ERROR: faltan variables de entorno: " + faltan.join(", "));
  print("Revisa el archivo .env y usa: docker exec --env-file .env ...");
  quit(1);
}

usuarios.forEach(function (u) {
  const pwd = process.env[u.env];
  if (adminDb.getUser(u.user)) {
    adminDb.updateUser(u.user, { pwd: pwd, roles: u.roles });
    print("Usuario actualizado: " + u.user);
  } else {
    adminDb.createUser({ user: u.user, pwd: pwd, roles: u.roles });
    print("Usuario creado: " + u.user);
  }
});

print("\n=== USUARIOS ===");
adminDb.getUsers().users.forEach(function (u) {
  print(u.user + " -> " + u.roles.map(r => r.role + "@" + r.db).join(", "));
});
