#!/bin/sh
# Publica la app del teléfono (docs/14-movil.md): las mismas pantallas de la extensión (src/)
# más movil/, en el repositorio público amarhuz/byu-companion-movil, que GitHub Pages sirve en
# https://amarhuz.github.io/byu-companion-movil/. Solo código: ningún dato ni clave.
#   sh movil/publicar.sh            → arma y sube
#   sh movil/publicar.sh --local    → solo arma (para probar con un servidor local)
#   node tests/banco/banco.mjs      → revisa las pantallas sin publicar (lo hace solo al publicar)
set -e
RAIZ=$(cd "$(dirname "$0")/.." && pwd)
DEST="${BYU_MOVIL_DIR:-$HOME/Documents/byu-companion-movil}"
mkdir -p "$DEST"

# Se publica solo lo guardado en commits: un cambio a medias (de otra sesión, sin probar) no llega
# al teléfono. Para probar en local (--local) se arma con lo que hay ahora en la carpeta.
if [ "$1" = "--local" ]; then
  FUENTE="$RAIZ"
else
  FUENTE=$(mktemp -d)
  trap 'rm -rf "$FUENTE"' EXIT
  git -C "$RAIZ" archive HEAD src movil | tar -x -C "$FUENTE"
fi

# El código de la extensión, sin lo que solo vive dentro de Chrome (scripts de página, worker, offscreen).
rsync -a --delete --exclude '.git' --exclude 'src/content/' --exclude 'src/background/' --exclude 'src/offscreen/' \
  --include 'src/***' --include 'movil/***' --exclude '*' "$FUENTE/" "$DEST/"
cp "$FUENTE/movil/index.html" "$FUENTE/movil/manifest.webmanifest" "$DEST/"
touch "$DEST/.nojekyll"
# Cada pantalla carga primero la plataforma del teléfono y se ajusta al ancho del iPhone.
for f in $(find "$DEST/src" -name '*.html' -not -path '*/vendor/*'); do
  python3 - "$f" <<'EOF'
import sys
p = sys.argv[1]
s = open(p, encoding='utf-8').read()
if '<script src="../../movil/plataforma.js">' not in s:
    s = s.replace('<head>', '<head>\n    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />\n    <meta name="apple-mobile-web-app-capable" content="yes" />\n    <link rel="manifest" href="../../manifest.webmanifest" />\n    <link rel="apple-touch-icon" href="../../movil/icono-180.png" />\n    <link rel="apple-touch-startup-image" media="(device-width: 393px) and (device-height: 852px) and (-webkit-device-pixel-ratio: 3) and (prefers-color-scheme: light)" href="../../movil/arranque-claro.png" />\n    <link rel="apple-touch-startup-image" media="(device-width: 393px) and (device-height: 852px) and (-webkit-device-pixel-ratio: 3)" href="../../movil/arranque-oscuro.png" />\n    <script src="../../movil/plataforma.js"></script>', 1)
open(p, 'w', encoding='utf-8').write(s)
EOF
done

# La app guardada en el teléfono (sw.js) va en la raíz, con la versión de esta publicación y la lista
# de sus archivos: al cambiar, el teléfono baja la versión entera y descarta la vieja (docs/16).
VERSION=$( [ "$1" = "--local" ] && date +%s || git -C "$RAIZ" rev-parse --short HEAD )
python3 - "$FUENTE/movil/sw.js" "$DEST" "$VERSION" <<'EOF'
import json, os, sys
fuente, dest, version = sys.argv[1:4]
archivos = ['index.html', 'manifest.webmanifest']
for raiz in ('src', 'movil'):
    for d, _, fs in os.walk(os.path.join(dest, raiz)):
        rel = os.path.relpath(d, dest)
        if rel.startswith(os.path.join('src', 'vendor')): continue  # pdf.js: se guarda al usarse
        for f in fs:
            if f.startswith('.') or f.endswith(('.sh', '.md')) or (rel == 'movil' and f in ('sw.js', 'index.html', 'manifest.webmanifest')): continue
            archivos.append(os.path.join(rel, f))
s = open(fuente, encoding='utf-8').read().replace('__VERSION__', version).replace('__PRECARGA__', json.dumps(sorted(set(archivos))))
open(os.path.join(dest, 'sw.js'), 'w', encoding='utf-8').write(s)
EOF

[ "$1" = "--local" ] && { echo "Armado en $DEST"; exit 0; }

# El banco de pantallas (docs/16, Fase 4): la app recién armada, a tamaño iPhone y con datos extremos,
# con letra normal y grande. Si algo se sale de la pantalla o da error, no se publica. En una
# emergencia: BANCO=0 sh movil/publicar.sh
if [ "${BANCO:-1}" != "0" ]; then
  echo "Revisando las pantallas (banco de pantallas)…"
  node "$RAIZ/tests/banco/banco.mjs" "$DEST" || { echo "No se publica: el banco de pantallas encontró problemas (arriba)."; exit 1; }
fi

cd "$DEST"
[ -d .git ] || { git init -q -b main; git remote add origin https://github.com/amarhuz/byu-companion-movil.git; }
git add -A
git commit -q -m "Publicar: $(cd "$RAIZ" && git log -1 --format='%h %s' | cut -c1-80)" || { echo "Nada nuevo que publicar."; exit 0; }
git push -q -u origin main
echo "Publicado: https://amarhuz.github.io/byu-companion-movil/"
