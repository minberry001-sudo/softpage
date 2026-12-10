# Publicar SoftPage gratis en GitHub Pages

SoftPage convierte los PDF en el navegador. El PDF `public/book.pdf` se incluye en el repositorio y cualquiera podrá descargarlo desde el sitio publicado. Los PDF que añadas después desde la biblioteca se quedan en el dispositivo donde los eliges.

## Publicarla

1. Abre GitHub Desktop e inicia sesión.
2. Selecciona **File → New repository** y elige esta carpeta: `C:\Users\Proyect\Desktop\Nueva carpeta`.
3. Pulsa **Create repository** y luego **Publish repository**. Elige un nombre sencillo, por ejemplo `softpage`, y deja el repositorio **público** para usar Pages con GitHub Free.
4. Comprueba que se incluyen los archivos de `public`, incluido `public/book.pdf`. El PDF original de la carpeta principal sigue excluido por `.gitignore`.
5. En GitHub, abre **Settings → Pages** y elige **GitHub Actions** como origen. El flujo incluido publicará automáticamente el contenido de `public`.

## Instalarla en el iPhone

Cuando GitHub muestre la dirección del sitio (normalmente `https://TU-USUARIO.github.io/softpage/`), ábrela en Safari y elige **Compartir → Añadir a pantalla de inicio**. La primera vez necesitas conexión para cargar la web; después podrás abrirla sin conexión.

Al abrirla, SoftPage descargará y procesará `book.pdf` automáticamente. Cada dispositivo guarda su propia biblioteca y progreso; no se sincronizan entre dispositivos. También puedes añadir otros PDF desde **Subir**. La importación de Word del servidor anterior no forma parte de esta versión estática.
