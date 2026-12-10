# Foro COPEI: conversaciones y adjuntos

El primer aporte propio habilita la lectura de la comunidad. Se puede responder a publicaciones y a otras respuestas. PostgreSQL y Storage verifican el acceso; quienes ya tenían aportes conservan el acceso automáticamente.

## Instalación en el proyecto existente

El propietario compartió los metadatos previos el 10 de diciembre de 2026: `forum_posts.id` es `bigint`, `user_id` es UUID y `forum_posts_content_check` permitía hasta 2000 caracteres. La migración se adapta a esa estructura y al backend de PLANNE existente, incluidos `profiles` y `certificate_demo_accounts`.

**Estado del proyecto existente:** el propietario ejecutó la migración y compartió `verificacion_foro`. Se confirmaron las columnas nuevas, las tres funciones públicas del foro, las políticas, la tabla de adjuntos y el bucket privado de 10 MB. No repetir el SQL en ese proyecto. Esta actualización incluye el frontend; la prueba funcional con cuentas reales se realiza después de publicar GitHub Pages.

1. Abrir el proyecto **cbzckqmihqvinrmpoheq**, **SQL Editor → New query**.
2. Copiar y ejecutar **todo** `migrations/202612100001_forum_threads_attachments.sql`, una sola vez. No volver a ejecutar las migraciones de certificados 001 ni de diagnósticos 002.
3. Ejecutar `audit/forum_verify.sql` y compartir su resultado. Comprueba funciones, columnas, políticas y el bucket privado; no muestra datos de participantes.
4. Publicar el frontend en GitHub Pages después de confirmar el resultado del SQL. No hacen falta nuevas Edge Functions, secretos ni configuración de Resend.

El script usa una transacción y un tiempo de espera de bloqueo de cinco segundos. Si falla en otra instalación, compartir el error completo antes de reintentar; no ejecutar fragmentos sueltos ni borrar tablas. En el proyecto existente el propietario realizó el SQL manualmente tras agotarse el tiempo de conexión por CLI.

## Datos y permisos

- Conserva IDs, autores, textos y fechas existentes. Añade `parent_id`, `rich_content` y `client_token`; los aportes anteriores siguen siendo publicaciones principales.
- Amplía el texto a 10 000 caracteres. Los nuevos nombres de autor y fechas se fijan en el servidor.
- Añade `forum_attachments` y el bucket privado `forum-attachments`: cinco archivos por mensaje, hasta 10 MB cada uno. Acepta JPG/JPEG, PNG, WebP, PDF, DOCX, XLSX, PPTX y TXT.
- Valida nombre, extensión, MIME, tamaño y existencia del objeto subido. No incorpora antivirus ni inspección del contenido binario de los archivos.
- `forum_publish` guarda el mensaje y sus referencias a archivos en una transacción. Un token por intento y un bloqueo de transacción evitan duplicados ante solicitudes simultáneas o respuestas perdidas.
- `forum_list` pagina publicaciones y respuestas y devuelve IDs como cadenas para conservar la precisión de `bigint` en JavaScript.
- Las políticas restrictivas limitan también las políticas permisivas antiguas. Usuarios sin aporte no pueden leer mensajes ni archivos ajenos. Demo no puede escribir datos reales; se comprueba también la lista de identidades demo ya existente.
- Los mensajes son inmutables desde el navegador: UPDATE/DELETE quedan bloqueados. La interfaz no incluye edición/borrado. Los archivos ya adjuntados tampoco pueden sobrescribirse ni borrarse desde el navegador.
- Las políticas de Storage afectan exclusivamente a `forum-attachments`, respetando los permisos de los demás buckets. No cambia diagnósticos, etapas, evaluaciones ni certificados.

Quill 2.0.3 se distribuye localmente, con licencia en `assets/vendor/quill-LICENSE.txt`. El contenido se guarda como texto y formato estructurado limitado; nunca se inserta HTML del participante. Los enlaces admiten HTTP/HTTPS. Las imágenes se descargan con autenticación y los documentos se descargan como archivos.

Las subidas preceden a la publicación. Una sesión interrumpida puede dejar objetos privados sin publicación. El propietario puede eliminar sus objetos no publicados; esta versión no incorpora una tarea automática de limpieza. No borrar adjuntos publicados durante una limpieza manual.

## Comprobación funcional

1. Una cuenta sin aportes ve el editor y el aviso para publicar primero; una consulta directa tampoco devuelve mensajes ajenos.
2. Publicar texto con formato y archivos. Comprobar el desbloqueo, la imagen, la descarga y la persistencia al recargar.
3. Con otra cuenta, publicar primero y responder a la publicación anterior. Responder también a una respuesta.
4. Comprobar celular/escritorio y los botones **Ver más publicaciones** / **Ver más respuestas**.
5. En demo, publicar y responder con archivos ficticios: todo permanece en memoria y desaparece al salir o recargar, sin llamadas al backend del foro.

Una confirmación perdida conserva el intento para reintentarlo sin duplicar. El texto se bloquea mientras se recupera la confirmación; **Crear otra solicitud con este texto** inicia un intento nuevo explícito. Un fallo del foro no bloquea el acceso al resto de PLANNE.

## Pruebas locales

Con las dependencias de desarrollo instaladas fuera del repositorio como indica el README de esta carpeta:

```powershell
node --test tests/certificate.test.cjs tests/certificate-security.integration.cjs tests/forum.test.cjs tests/forum-security.integration.cjs
node tests/forum-browser.cjs
node tests/certificate-browser.cjs
```

Las pruebas del foro usan la aplicación y Quill reales, PostgreSQL efímero (PGlite), las políticas/RPC de esta migración y un puente HTTP local para Storage. No contactan Supabase real. Las capturas quedan en la carpeta temporal `planne-forum-browser`.
