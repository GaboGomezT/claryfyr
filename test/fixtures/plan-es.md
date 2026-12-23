# Mover las facturas a una cola

## Contexto

El servicio crea las facturas con una tarea nocturna, p. ej. a las 02:00 UTC. En
noviembre pasó de 6.000 cuentas y dos veces terminó después de las 05:00, cuando
empieza la copia de seguridad. ¿Qué pasa si se cae a la mitad? Nadie sabe qué
cuentas ya se procesaron, y hay que comparar el registro del proveedor con la
tabla a mano.

## Enfoque

Usaremos la base de datos actual como cola, p. ej. Redis queda descartado. La
tabla `invoice_jobs` guarda la versión v1.2 del archivo config.json y usa
Node.js 22. Un índice único evita duplicados, i.e. una segunda inserción no hace
nada. El Sr. Pérez revisará los fallos aprox. 3 veces al día.

## Riesgos

- Una caída entre el envío y el registro puede duplicar un correo. El proveedor
  ofrece claves de idempotencia durante 24 horas.
- El panel depende de la actualización de métricas de enero.
