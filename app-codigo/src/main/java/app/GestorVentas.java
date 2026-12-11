package app;

import com.mongodb.ReadConcern;
import com.mongodb.TransactionOptions;
import com.mongodb.WriteConcern;
import com.mongodb.client.ClientSession;
import com.mongodb.client.MongoClient;
import com.mongodb.client.MongoCollection;
import com.mongodb.client.model.Filters;
import com.mongodb.client.model.Updates;
import com.mongodb.client.result.UpdateResult;
import org.bson.Document;
import org.bson.types.ObjectId;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.Date;
import java.util.concurrent.TimeUnit;

/**
 * Registro de ventas con transaccion ACID.
 * Descuenta stock de inventario, guarda la venta y registra el evento
 * en una sola transaccion: o se hace todo o no se hace nada.
 *
 * medicamento_id y sede_id son ObjectId (asi lo exige el validador de
 * la coleccion inventario, ver database/validaciones.js).
 */
public class GestorVentas {

    public static class StockInsuficienteException extends RuntimeException {
        public StockInsuficienteException(String msg) { super(msg); }
    }

    public static class DeadlineException extends RuntimeException {
        public DeadlineException(String msg) { super(msg); }
    }

    private static final long DEADLINE_MS = 5000;

    private final MongoClient client;
    private final MongoCollection<Document> inventario;
    private final MongoCollection<Document> ventas;
    private final MongoCollection<Document> eventos;

    public GestorVentas(MongoClient client) {
        this.client = client;
        var db = client.getDatabase("farmacia");
        this.inventario = db.getCollection("inventario");
        this.ventas = db.getCollection("ventas");
        this.eventos = db.getCollection("eventos");
    }

    public ObjectId vender(ObjectId medicamentoId, ObjectId sedeId, int cantidad, double precioUnitario) {
        if (medicamentoId == null || sedeId == null) {
            throw new IllegalArgumentException("medicamentoId y sedeId son obligatorios");
        }
        if (cantidad <= 0) throw new IllegalArgumentException("cantidad invalida");

        // Total con 2 decimales exactos (evita 0.1 + 0.2 = 0.30000000000000004)
        final double total = BigDecimal.valueOf(precioUnitario)
            .multiply(BigDecimal.valueOf(cantidad))
            .setScale(2, RoundingMode.HALF_UP)
            .doubleValue();

        TransactionOptions opts = TransactionOptions.builder()
            .readConcern(ReadConcern.SNAPSHOT)
            .writeConcern(WriteConcern.MAJORITY)
            .maxCommitTime(DEADLINE_MS, TimeUnit.MILLISECONDS)
            .build();

        final long limite = System.currentTimeMillis() + DEADLINE_MS;

        try (ClientSession session = client.startSession()) {
            return session.withTransaction(() -> {
                verificarDeadline(limite);

                // 1. validar + 2. descontar (atomico, protege ante concurrencia)
                UpdateResult r = inventario.updateOne(session,
                    Filters.and(
                        Filters.eq("medicamento_id", medicamentoId),
                        Filters.eq("sede_id", sedeId),
                        Filters.gte("stock", cantidad)),
                    Updates.combine(
                        Updates.inc("stock", -cantidad),
                        Updates.set("fecha_actualizacion", new Date())));

                if (r.getModifiedCount() == 0) {
                    throw new StockInsuficienteException(
                        "Stock insuficiente: " + medicamentoId + " en " + sedeId);
                }

                verificarDeadline(limite);

                // 3. registrar venta
                ObjectId ventaId = new ObjectId();
                ventas.insertOne(session, new Document("_id", ventaId)
                    .append("medicamento_id", medicamentoId)
                    .append("sede_id", sedeId)
                    .append("cantidad", cantidad)
                    .append("total", total)
                    .append("fecha", new Date()));

                // 4. registrar evento
                eventos.insertOne(session, new Document("tipo", "VENTA")
                    .append("venta_id", ventaId)
                    .append("medicamento_id", medicamentoId)
                    .append("sede_id", sedeId)
                    .append("cantidad", cantidad)
                    .append("fecha", new Date()));

                return ventaId; // COMMIT
            }, opts);
        }
        // Cualquier excepcion => ROLLBACK automatico
    }

    private void verificarDeadline(long limite) {
        if (System.currentTimeMillis() > limite) {
            throw new DeadlineException("Deadline excedido");
        }
    }
}
