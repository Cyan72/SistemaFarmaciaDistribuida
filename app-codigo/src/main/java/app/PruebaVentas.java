package app;

import app.GestorVentas.StockInsuficienteException;
import com.mongodb.client.MongoClient;
import com.mongodb.client.MongoDatabase;
import com.mongodb.client.model.Filters;
import com.mongodb.client.model.ReplaceOptions;
import com.mongodb.client.model.UpdateOptions;
import conexion.ConexionMongo;
import org.bson.Document;
import org.bson.conversions.Bson;
import org.bson.types.Decimal128;
import org.bson.types.ObjectId;

import java.math.BigDecimal;
import java.util.Date;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Pruebas de ventas: transaccion valida, rollback y concurrencia.
 *
 * Usa un medicamento y una sede de prueba (codigos MED-TEST / SED-TEST) con
 * sus propios ObjectId, y los elimina al terminar, asi no toca los datos reales.
 *
 * Ejecucion (dentro de Docker):
 *   docker compose --profile pruebas run --rm java-ventas
 */
public class PruebaVentas {

    static final String COD_MED = "MED-TEST";
    static final String COD_SEDE = "SED-TEST";

    static MongoDatabase db;
    static ObjectId medId;
    static ObjectId sedeId;
    static int fallos = 0;

    public static void main(String[] args) {
        try {
            MongoClient client = ConexionMongo.getCliente();
            db = client.getDatabase("farmacia");
            GestorVentas gestor = new GestorVentas(client);

            prepararDatosDePrueba();

            // 1. Venta valida completa
            resetStock(10);
            gestor.vender(medId, sedeId, 3, 5.0);
            check("venta valida descuenta stock", stock() == 7);
            check("venta valida registra venta",
                db.getCollection("ventas").countDocuments(Filters.eq("medicamento_id", medId)) == 1);
            check("venta valida registra evento",
                db.getCollection("eventos").countDocuments(Filters.eq("medicamento_id", medId)) == 1);

            // 2. Error sin cambios parciales
            resetStock(2);
            long ventasAntes = db.getCollection("ventas").countDocuments();
            long eventosAntes = db.getCollection("eventos").countDocuments();
            boolean fallo = false;
            try {
                gestor.vender(medId, sedeId, 5, 5.0);
            } catch (StockInsuficienteException e) {
                fallo = true;
            }
            check("stock insuficiente lanza error", fallo);
            check("sin cambios en stock", stock() == 2);
            check("sin venta parcial", db.getCollection("ventas").countDocuments() == ventasAntes);
            check("sin evento parcial", db.getCollection("eventos").countDocuments() == eventosAntes);

            // 3. Dos compradores simultaneos, stock = 1
            resetStock(1);
            ExecutorService pool = Executors.newFixedThreadPool(2);
            CountDownLatch inicio = new CountDownLatch(1);
            AtomicInteger ok = new AtomicInteger();
            AtomicInteger rechazadas = new AtomicInteger();
            for (int i = 0; i < 2; i++) {
                pool.submit(() -> {
                    try {
                        inicio.await();
                        gestor.vender(medId, sedeId, 1, 5.0);
                        ok.incrementAndGet();
                    } catch (StockInsuficienteException e) {
                        rechazadas.incrementAndGet();
                    } catch (Exception e) {
                        e.printStackTrace();
                    }
                });
            }
            inicio.countDown();
            pool.shutdown();
            pool.awaitTermination(30, TimeUnit.SECONDS);

            check("concurrencia: 1 venta exitosa", ok.get() == 1);
            check("concurrencia: 1 rechazada", rechazadas.get() == 1);
            check("concurrencia: stock final 0", stock() == 0);
        } catch (Exception e) {
            e.printStackTrace();
            fallos++;
        } finally {
            limpiar();
            ConexionMongo.cerrar();
        }

        System.out.println(fallos == 0 ? "\nTODAS LAS PRUEBAS PASARON" : "\nPRUEBAS FALLIDAS: " + fallos);
        if (fallos > 0) System.exit(1);
    }

    /** Crea (si no existen) la sede y el medicamento de prueba, respetando los validadores. */
    static void prepararDatosDePrueba() {
        db.getCollection("sedes").updateOne(
            Filters.eq("codigo", COD_SEDE),
            new Document("$setOnInsert", new Document("codigo", COD_SEDE)
                .append("nombre", "Sede de prueba")
                .append("ciudad", "Arequipa")
                .append("direccion", "Prueba")
                .append("activo", false)),
            new UpdateOptions().upsert(true));
        db.getCollection("medicamentos").updateOne(
            Filters.eq("codigo", COD_MED),
            new Document("$setOnInsert", new Document("codigo", COD_MED)
                .append("nombre", "Medicamento de prueba")
                .append("categoria", "Prueba")
                .append("precio", new Decimal128(new BigDecimal("5.00")))
                .append("activo", false)),
            new UpdateOptions().upsert(true));

        sedeId = db.getCollection("sedes").find(Filters.eq("codigo", COD_SEDE)).first().getObjectId("_id");
        medId = db.getCollection("medicamentos").find(Filters.eq("codigo", COD_MED)).first().getObjectId("_id");
    }

    static Bson filtroInventario() {
        return Filters.and(Filters.eq("medicamento_id", medId), Filters.eq("sede_id", sedeId));
    }

    /** Deja el inventario de prueba con el stock indicado (documento valido segun el esquema). */
    static void resetStock(int stock) {
        db.getCollection("inventario").replaceOne(
            filtroInventario(),
            new Document("medicamento_id", medId)
                .append("sede_id", sedeId)
                .append("stock", stock)
                .append("stock_minimo", 0)
                .append("fecha_actualizacion", new Date()),
            new ReplaceOptions().upsert(true));
    }

    static int stock() {
        Document d = db.getCollection("inventario").find(filtroInventario()).first();
        return d.getInteger("stock");
    }

    /** Borra todo lo creado por la prueba. */
    static void limpiar() {
        try {
            if (db == null || medId == null || sedeId == null) return;
            db.getCollection("inventario").deleteMany(filtroInventario());
            db.getCollection("ventas").deleteMany(Filters.eq("medicamento_id", medId));
            db.getCollection("eventos").deleteMany(Filters.eq("medicamento_id", medId));
            db.getCollection("medicamentos").deleteOne(Filters.eq("_id", medId));
            db.getCollection("sedes").deleteOne(Filters.eq("_id", sedeId));
        } catch (Exception e) {
            System.err.println("No se pudo limpiar los datos de prueba: " + e.getMessage());
        }
    }

    static void check(String nombre, boolean cond) {
        System.out.println((cond ? "[OK]   " : "[FAIL] ") + nombre);
        if (!cond) fallos++;
    }
}
