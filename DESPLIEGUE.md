# Publicar SoftPage gratis en GitHub Pages

La web procesa los PDF directamente en el navegador. El archivo y el texto convertido se quedan en el dispositivo donde los elijas; no se envían a GitHub ni a un servidor.

## Publicarla

1. Abre GitHub Desktop e inicia sesión.
2. Selecciona **File → New repository** y elige esta carpeta: `C:\Users\Proyect\Desktop\Nueva carpeta`.
3. Pulsa **Create repository** y luego **Publish repository**. Elige un nombre sencillo, por ejemplo `softpage`, y deja el repositorio **público** para usar Pages con GitHub Free.
4. Antes de publicar, comprueba que el PDF no aparece entre los archivos para subir. `.gitignore` ya excluye los PDF de la carpeta principal.
5. En GitHub, abre **Settings → Pages** y elige **GitHub Actions** como origen. El flujo incluido publicará automáticamente el contenido de `public`.

## Instalarla en el iPhone

Cuando GitHub muestre la dirección del sitio (normalmente `https://TU-USUARIO.github.io/softpage/`), ábrela en Safari y elige **Compartir → Añadir a pantalla de inicio**. La primera vez necesitas conexión para cargar la web; después podrás abrirla sin conexión.

En SoftPage, pulsa **Subir** y elige el PDF desde Archivos. Cada dispositivo guarda su propia biblioteca y progreso; no se sincronizan entre dispositivos. La web actual procesa PDF; la importación de Word del servidor anterior no forma parte de esta versión estática.
