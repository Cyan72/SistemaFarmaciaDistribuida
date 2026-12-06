# Seguridad — usuarios, roles, keyFile y backup

**Responsable:** parte 4 (Seguridad y métricas)

La autenticación se activa **al final**, con un archivo aparte (`compose.seguridad.yaml`),
para no frenar a los demás módulos mientras terminan.

## Roles

| Usuario | Rol MongoDB | Quién lo usa |
|---|---|---|
| `admin_farmacia` | `root` | Solo administración |
| `app_ventas` | `readWrite` en `farmacia` | App Java (ventas y transacciones) |
| `analista` | `read` en `farmacia` | MapReduce / analítica |
| `monitor` | `clusterMonitor` + `readWrite` en `farmacia_metricas` | Scripts de `monitoring/` |
| `respaldo` | `backup` + `restore` | Backup y restore |

Todos se crean en la base `admin`, así que las URI llevan `authSource=admin`.

## Pasos

1. **Contraseñas**: copiar `.env.example` a `.env`, cambiar los valores (solo letras y números)
   y agregar `.env` y `security/mongo-keyfile` al `.gitignore`.
2. **keyFile** (clave compartida entre los 3 nodos):
   - PowerShell:
     ```powershell
     $b = New-Object byte[] 756; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
     [Convert]::ToBase64String($b) | Set-Content -NoNewline security/mongo-keyfile
     ```
   - Bash: `openssl rand -base64 756 > security/mongo-keyfile`
3. **Crear usuarios** (con la autenticación todavía apagada y el clúster levantado):
   ```
   docker cp security/crear_usuarios.js mongo1:/tmp/crear_usuarios.js
   docker exec --env-file .env mongo1 mongosh --port 27017 --quiet /tmp/crear_usuarios.js
   ```
   `mongo1` debe ser el PRIMARY (el script lo verifica).
4. **Avisar al equipo** y activar la autenticación:
   ```
   docker compose -f compose.yaml -f compose.seguridad.yaml up -d
   ```
5. **Comprobar**:
   - Sin credenciales debe fallar:
     `docker exec mongo1 mongosh --port 27017 --quiet --eval "db.getSiblingDB('farmacia').medicamentos.countDocuments({})"`
   - Con `app_ventas` debe funcionar, y con `analista` debe leer pero **rechazar escrituras**.
6. **Volver atrás** si algo falla: `docker compose up -d --force-recreate mongo1 mongo2 mongo3`.

## Lo que cambia para los demás módulos

- La URI de Java pasa a ser
  `mongodb://app_ventas:<clave>@mongo1:27017,mongo2:27018,mongo3:27019/farmacia?replicaSet=rs0&authSource=admin`
  (`compose.seguridad.yaml` ya la pone en `java-prueba` leyendo `.env`).
- Los comandos `docker exec mongo1 mongosh ...` de los README necesitan `-u` y `-p`
  (con `--authenticationDatabase admin`).
- `docker/iniciar_rs.js` usa `rs.status()` sin credenciales. Por eso el override usa
  `security/iniciar_rs_seguro.js`. El primer `rs.initiate()` debe hacerse **antes** de activar la auth.

## Backup y restore

Verificar primero que la imagen trae las herramientas: `docker exec mongo1 mongodump --version`.

```
# Backup
docker exec --env-file .env mongo1 sh -c 'mongodump --host mongo1 --port 27017 -u respaldo -p "$MONGO_BACKUP_PASSWORD" --authenticationDatabase admin --db farmacia --archive=/tmp/farmacia.archive --gzip'
docker cp mongo1:/tmp/farmacia.archive ./backups/farmacia.archive

# Restore (borra y recrea las colecciones de farmacia)
docker cp ./backups/farmacia.archive mongo1:/tmp/farmacia.archive
docker exec --env-file .env mongo1 sh -c 'mongorestore --host mongo1 --port 27017 -u respaldo -p "$MONGO_BACKUP_PASSWORD" --authenticationDatabase admin --archive=/tmp/farmacia.archive --gzip --nsInclude "farmacia.*" --drop'
```
Los backups no se suben a Git (agregar `backups/` al `.gitignore`).
