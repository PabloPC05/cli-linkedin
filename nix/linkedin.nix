# La CLI `linkedin` (src/linkedin.mjs y src/lib) empaquetada con Node 22. Sin dependencias: no hay `npm install`.
{
  lib,
  stdenvNoCC,
  makeWrapper,
  nodejs_22,
}:

stdenvNoCC.mkDerivation {
  pname = "linkedin";
  version = "1.0.0";

  src = lib.fileset.toSource {
    root = ../src;
    fileset = lib.fileset.unions [
      ../src/linkedin.mjs
      ../src/lib
    ];
  };

  nativeBuildInputs = [ makeWrapper ];
  dontConfigure = true;
  dontBuild = true;

  installPhase = ''
    runHook preInstall
    mkdir -p $out/lib/linkedin
    cp linkedin.mjs $out/lib/linkedin/
    cp -r lib $out/lib/linkedin/
    chmod +x $out/lib/linkedin/linkedin.mjs
    makeWrapper ${lib.getExe nodejs_22} $out/bin/linkedin \
      --add-flags $out/lib/linkedin/linkedin.mjs
    runHook postInstall
  '';

  meta = {
    description = "linkedin: tu LinkedIn como comandos (leer, publicar y borrar)";
    license = lib.licenses.mit;
    mainProgram = "linkedin";
    platforms = lib.platforms.linux ++ lib.platforms.darwin;
  };
}
