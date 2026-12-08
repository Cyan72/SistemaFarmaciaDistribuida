// MapReduce para el sistema de farmacia.
// Se usan ventas de prueba para no cambiar los datos del equipo.

const farmacia = db.getSiblingDB("farmacia");

// Ventas de ejemplo de las tres sucursales.
const ventas = [
    { sede: "Arequipa Centro", medicamento: "Paracetamol", cantidad: 10, total: 10.00 },
    { sede: "Arequipa Centro", medicamento: "Ibuprofeno", cantidad: 5, total: 7.50 },
    { sede: "Cayma", medicamento: "Paracetamol", cantidad: 8, total: 8.00 },
    { sede: "Cayma", medicamento: "Amoxicilina", cantidad: 4, total: 10.00 },
    { sede: "Cerro Colorado", medicamento: "Paracetamol", cantidad: 12, total: 12.00 },
    { sede: "Cerro Colorado", medicamento: "Ibuprofeno", cantidad: 6, total: 9.00 }
];

// Guardamos los datos de prueba.
farmacia.ventas_demo.deleteMany({});
farmacia.ventas_demo.insertMany(ventas);

// MAP: separa las ventas por nombre de medicamento.
const mapFuncion = function() {
    emit(this.medicamento, {
        cantidad: this.cantidad,
        total: this.total
    });
};

// REDUCE: suma las cantidades y los montos de cada medicamento.
const reduceFuncion = function(medicamento, datos) {
    let cantidadTotal = 0;
    let montoTotal = 0;

    datos.forEach(function(dato) {
        cantidadTotal = cantidadTotal + dato.cantidad;
        montoTotal = montoTotal + dato.total;
    });

    return {
        cantidad: cantidadTotal,
        total: montoTotal
    };
};

// Ejecutamos MapReduce y guardamos el resultado.
farmacia.ventas_demo.mapReduce(
    mapFuncion,
    reduceFuncion,
    { out: "resumen_ventas_demo" }
);

// Mostramos el resumen en pantalla.
print("RESUMEN DE VENTAS POR MEDICAMENTO");
printjson(farmacia.resumen_ventas_demo.find().sort({ _id: 1 }).toArray());
