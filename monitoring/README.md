# Monitoring — métricas y prueba de failover

**Responsable:** parte 4 (Seguridad y métricas)

Todo corre con `mongosh` dentro de un contenedor del clúster (que ya resuelve los nombres
`mongo1`, `mongo2`, `mongo3`). Si la autenticación está activa, agregar `--env-file .env`
(el script usa el usuario `monitor`). Sin autenticación, `--env-file` no hace falta.

## 1. Foto de métricas — `metricas_cluster.js`

```
docker cp monitoring/metricas_cluster.js mongo2:/tmp/metricas_cluster.js
docker exec --env-file .env mongo2 mongosh --port 27018 --quiet /tmp/metricas_cluster.js
```

Muestra estado de nodos, **replication lag** (por optime y medido con una sonda en ms),
**transacciones confirmadas/abortadas** (salen de `serverStatus`, sin tocar el código de ventas),
**TTL expirados** y conexiones.

## 2. Prueba de failover — `monitor_failover.js`

Ejecutarlo en un nodo que **no** se va a tumbar (por ejemplo `mongo3`, si el PRIMARY es `mongo1`).

Terminal 1:
```
docker cp monitoring/monitor_failover.js mongo3:/tmp/monitor_failover.js
docker exec --env-file .env -e DURACION_S=90 mongo3 mongosh --port 27019 --quiet /tmp/monitor_failover.js
```
Terminal 2 (con el monitor corriendo):
```
docker stop mongo1      # tumba el PRIMARY; esperar ~25 s
docker start mongo1     # el nodo vuelve y se sincroniza
```
Al terminar imprime un resumen: detección, nuevo PRIMARY, indisponibilidad de escritura,
recuperación del nodo, escrituras confirmadas/fallidas y latencia media/p95.

## Métricas que cubre (especificación)

| Métrica | De dónde sale |
|---|---|
| Latencia media y p95 | `monitor_failover.js` |
| Tiempo de detección | `monitor_failover.js` |
| Tiempo total de failover | `monitor_failover.js` (indisponibilidad de escritura) |
| Replication lag | `metricas_cluster.js` |
| Tx confirmadas / abortadas | `metricas_cluster.js` (`serverStatus`) |
| TTL expirados | `metricas_cluster.js` (índice TTL de `heartbeats`, 120 s) |
| Stale reads | No se permiten: el driver lee del PRIMARY con `ReadConcern.MAJORITY` |
| Duración MapReduce | Pendiente (parte 5) |

Las colecciones de métricas viven en la base `farmacia_metricas`, separada de `farmacia`.
El TTL de MongoDB borra cada ~60 s, así que los "TTL expirados" aparecen tras unos minutos.
