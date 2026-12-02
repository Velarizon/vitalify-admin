# Prueba local de renovación Vitalify

Usa datos ficticios y dos proyectos Supabase en Docker. Necesitas Docker abierto, Node, Bun y las dependencias instaladas en los dos repositorios. Usa las ramas que contienen la renovación de caja y el canje de Trainer. La primera ejecución descarga la CLI y las imágenes necesarias.

Desde la raíz de `vitalify-admin`:

```powershell
node scripts/local-renewal.mjs start
```

Si el checkout de Trainer tiene otra ubicación, pásala como segundo argumento a `start`, `trainer` y `reset`. La ruta predeterminada es `../vitalify-trainner-app`.

Para Trainer, abre un emulador Android que tenga instalado el *development build* del repositorio. Si hace falta instalarlo, ejecuta `bun run android` desde `vitalify-trainner-app` y cierra ese proceso de Metro antes de continuar. El script configura el acceso del emulador a los puertos locales mediante ADB. Mantén abiertos estos comandos en dos terminales, desde `vitalify-admin`:

```powershell
node scripts/local-renewal.mjs admin
```

```powershell
node scripts/local-renewal.mjs trainer
```

| Pantalla | Dirección | Cuenta ficticia |
| --- | --- | --- |
| Caja | http://127.0.0.1:3010/clients | `caja@vitalify.test` |
| Trainer | Emulador Android | `socio.app@vitalify.test` o `socio.gym@vitalify.test` |

La contraseña de todas las cuentas ficticias es `Local-Renovacion-2026!`. El panel usa dos Supabase locales, en `127.0.0.1:45121` y `127.0.0.1:46121`. Los archivos y secretos que genera el script quedan en `.local-renewal/`, fuera de Git.

Si caja ya abre en el puerto `3010` y Trainer está conectado al Metro del puerto `8089`, puedes usar esas instancias. Para arrancarlas de nuevo, detén primero el proceso anterior con **Ctrl+C** en la terminal que lo inició.

## Prueba manual

1. En **Clientes**, abre **Vitalify** para Sofía Prueba y elige **Renovar solo Vitalify**. Confirma un pago en efectivo de $99 MXN y anota el folio, el código y el vencimiento. **Consultar último código** debe devolver el mismo folio y código.
2. En Trainer, entra primero con `socio.gym@vitalify.test`. Ve a **Configuración → Entrenador y suscripción → Suscripción → Canjear código** y verifica que la app rechaza el código. Luego inicia sesión con `socio.app@vitalify.test`, aplica el código y compara la fecha de la app con la de caja. Vuelve a ingresarlo para verificar que figura como usado.
3. En caja, elige **Renovar** para Mateo Prueba con el complemento de Vitalify. El total esperado es $549 MXN. Canjea el código con `socio.gym@vitalify.test` y compara la fecha. En **Pagos** debe aparecer un registro por renovación.

La terminal Hikvision queda sin configurar en este entorno. Durante la renovación del gimnasio puede aparecer una advertencia de terminal. El pago y el código se pueden seguir verificando.

## Repetir o apagar

Con caja abierta, `node scripts/local-renewal.mjs smoke` ejecuta el mismo recorrido mediante la API de caja y las sesiones reales de Auth. Usa los dos socios y registra pagos ficticios en las bases locales. Ejecuta `reset` antes de repetirlo o de alternar entre la prueba manual y la automática.

- `node scripts/local-renewal.mjs reset` reinicia solo estas dos bases locales y recrea las cuentas ficticias. Borra sus pagos y canjes de prueba.
- `node scripts/local-renewal.mjs stop` apaga solo estos dos proyectos. Para cerrar Next o Expo, pulsa **Ctrl+C** en su terminal.
- `node scripts/local-renewal.mjs prepare` genera las configuraciones y copia las migraciones sin arrancar Docker.

Los esquemas de `admin.sql` y `trainer.sql` cubren el flujo de renovación. Los cambios de aplicación se prueban con las migraciones reales copiadas al entorno local.
