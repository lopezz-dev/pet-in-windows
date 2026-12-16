# Pet in Windows

Mascotas pixel-art que se pasean por encima de tu barra de tareas de Windows, una por cada
sesión de **Claude Code**, para que veas de un vistazo cómo van tus agentes mientras haces otra
cosa (o juegas).

| Estado del agente | Qué hace la mascota |
| --- | --- |
| Trabajando (ejecutando una herramienta) | Se pone el casco de minero y pica piedra (chispas, gotas de sudor) |
| Pensando | Pasea despacio con una nube de pensamiento `...` |
| Terminado, esperando tu respuesta | Celebra con confeti y «¡Listo!», vuelve a su sitio y se duerme (`Zzz`) |
| Necesita tu permiso | Salta con una `!` roja y un bocadillo «¡Te necesito!» |
| Subagente en marcha | Una mascota pequeña que sigue a su madre |
| Sesión anidada (creada por otra, p. ej. con Mage) | Una mascota hija que sigue a su creadora |

Deja el ratón quieto un momento sobre una mascota para ver el proyecto, la rama, qué está haciendo y la
última tarea o respuesta (si solo pasas por encima, los clics siguen llegando a lo que hay debajo).

| Gesto | Qué pasa |
| --- | --- |
| Clic en una mascota activa | Fija el bocadillo (30 s, o hasta otro clic) |
| Clic en una dormida | Se aparta a un hueco libre, por si estaba encima de un botón |
| Clic central | La despides: se va hasta que esa conversación vuelva a trabajar |
| Clic derecho | Abre los ajustes |
| Bandeja → **Despedir a las dormidas** | Se van todas las que ya terminaron |

Las dormidas se vuelven transparentes cuando el ratón se acerca, para que veas lo que tapan.
La bombilla de las antenas (o la linterna del casco) también indica el estado por color. Fuera de las mascotas la ventana
deja pasar los clics, así que no estorba.

## Dock

Por defecto las conversaciones viven en un **dock**: una píldora pequeña junto a la bandeja con la cabeza
de cada mascota y un punto de estado, así no tapan botones de la barra de tareas.

| Gesto | Qué pasa |
| --- | --- |
| Ratón quieto sobre la píldora | Se despliega la lista: filtros por origen (Claude Code, Claude Desktop, Codex…), proyecto, rama, qué hace y acciones |
| Clic en la píldora | Lo deja abierto (otro clic lo cierra) |
| Arrastrar la píldora | Lo mueves donde quieras y se recuerda |
| Clic derecho | Abre los ajustes |

Los avisos salen del propio dock, apilados por prioridad: permiso, pregunta con opciones y «terminado»
(con confeti, si celebrar está activado, y se pliega a los 6 s). En **Ajustes → Vista** eliges dock,
mascotas paseando (el modo clásico) o ambos, y la posición: abajo a la derecha o a la izquierda, arriba al
centro, en un lateral o personalizada.

**Familias.** Las sesiones que crea otra sesión (anidadas) salen debajo de su creadora, marcadas como
«hija de…», y los subagentes como cabecitas dentro de su conversación. Cuando una hija le pregunta algo a
su creadora sale como «Le pregunta», no como terminada; si la creadora está parada, el dock te avisa a
ti. Con **Mostrar todas las conversaciones** apagado, las que llevan tiempo dormidas se ocultan (y
vuelven a ocultarse al apagarlo otra vez).

## Modo travieso

Bandeja → **Modo travieso: activar / desactivar** (o **Ajustes → Travieso**) suelta a una mascota por todo el escritorio
del monitor principal, como un bicho de escritorio con mala leche, pero arte original:

- Persigue el cursor, lo agarra y se lo lleva (si forcejeas con el ratón lo suelta, enfadada). Nunca
  lo coge con el botón pulsado ni si el cursor está en otro monitor.
- Trae notas y memes en ventanitas propias, caminando de espaldas para no taparse.
- Se enfada si la coges y la arrastras, si cierras enseguida lo que te ha traído o si le quitas la
  nota de la boca; si mueves una de sus notas, va a por ella y la devuelve a su sitio.
- Cuando un agente te necesita o termina, te trae el aviso.

Nivel tranquilo, normal o caos, personaje y qué puede hacer (cursor, notas, avisos, huellas), en
Ajustes. Bandeja → **¡Quieta!** la manda a dormir una siesta de 10 minutos.

## Descargar

1. Ve a [**Releases**](../../releases/latest) y baja `Pet.in.Windows_x.y.z_x64-setup.exe`.
2. Instálalo. Windows SmartScreen avisará de «editor desconocido», porque el instalador aún no está
   firmado: **Más información → Ejecutar de todas formas**.
3. Aparecerá un icono en la bandeja del sistema. Abre una conversación de
   [Claude Code](https://claude.com/claude-code) (terminal, IDE o app de escritorio) y verás su mascota.

Requisitos: Windows 10/11 y Claude Code. Sin configurar nada, lee los archivos que Claude Code
guarda en `~/.claude`, sin red ni cuentas. Con la [integración por hooks](#integración-hooks) los
estados son exactos y puedes responder permisos desde el dock; Codex y Gemini CLI también pueden
avisar a la app (ver más abajo).

> Proyecto de la comunidad, sin relación con Anthropic.

## Temáticas

| Tema | Detalle | Trabajando | Indicador de estado |
| --- | --- | --- | --- |
| Bichito | El original, con antenas | Casco de minero + pico y roca | Bombillas de las antenas |
| Gatete | Orejas, bigotes, cola y `:3` | Casco de minero + pico y roca | Cascabel del collar |
| Slime | Gelatina que rebota en vez de andar | Casco de minero + pico y roca | Núcleo brillante |
| Fantasmita | Flota con el borde ondulado | Varita mágica con chispas | Fuego fatuo |
| Caballero | Yelmo con nasal | Espada contra un muñeco de entrenamiento | Penacho |
| Mago | Sombrero puntiagudo con estrella | Varita mágica con chispas | Pompón del sombrero |

También hay **Mezcla**: un tema distinto por conversación.

Cada tema tiene su escena en **Ajustes → Personajes** (paracaídas, caja de cartón, rebote, ventana
fantasma, propulsores, hechizo), dibujada en código en `src/splash.ts` con el color de la mascota.
Las cabezas del dock están en `src/heads.ts`.

### Añadir una temática

Las temáticas son código, no imágenes: `src/art.ts` → `THEMES` más su adorno de cabeza en `drawPet`
(y, si quieres, una herramienta en `drawTool` y un objetivo en `drawTarget`). Con `npm run dev` y
`/settings.html` las ves al momento en la vista previa. Los PR con temas nuevos son bienvenidos.

> **Solo arte original.** No se aceptan personajes, logos ni diseños reconocibles de juegos, series
> o marcas (aunque estén «pixelados» o renombrados). Los temas inspirados en géneros (fantasía,
> ciencia ficción, terror cuqui…) son perfectos.

## Cómo funciona

- **Sin configuración.** Las conversaciones abiertas salen del registro de procesos de Claude Code,
  `~/.claude/sessions/<pid>.json`: cada proceso `claude` vivo tiene su id de sesión, nombre y estado
  `busy`/`idle`. Los detalles (herramienta en curso, tarea, última respuesta) salen de los transcripts,
  `~/.claude/projects/<proyecto>/<sesión>.jsonl`, y los subagentes de `<sesión>/subagents/`.
  Si usas `CLAUDE_CONFIG_DIR`, se respeta.
- **Qué mascotas se ven.** Por defecto, solo las conversaciones que están trabajando, más las que terminaron
  hace poco (5 min, configurable; «Al momento» las despide tras celebrarlo). El tiempo se cuenta desde la
  última escritura de la conversación o desde que el registro la marcó `idle`, lo que sea mayor, así que
  sobrevive a reinicios de la app.
- **Procesos muertos.** Si Claude Code se cuelga, deja su `sessions/<pid>.json`, y Windows puede dar ese PID a
  otro programa. Por eso se comprueba que el proceso con ese PID arrancó antes que la sesión; si no, se ignora. La app de escritorio mantiene vivos procesos
  `idle` de muchas conversaciones antiguas, y esas no aparecen salvo que actives «Mostrar todas las
  conversaciones abiertas».
- Abrir una conversación en la app de escritorio levanta un proceso que sale `busy` un momento. Solo cuenta
  como actividad si la transcripción se escribe después de que arranque ese proceso.
- **«Necesita tu permiso»** = el proceso está `idle` pero la última llamada a una herramienta no tiene
  resultado.
- Con versiones antiguas de Claude Code sin registro, se usan los transcripts modificados recientemente.

## Ajustes

Desde la bandeja (**Ajustes…**) o con clic derecho sobre una mascota. Hay vista previa en vivo y se
guarda solo, en `%APPDATA%/dev.petinwindows.app/settings.json`:

- **Personajes:** temática (o mezcla), cada una con su escena animada, y color: uno distinto por
  conversación (eliges qué colores entran en la rotación) o el mismo para todas.
- **Conversaciones:** cuánto tiempo siguen visibles las terminadas, mostrar también las dormidas,
  subagentes y celebración. Vale para el dock y para las mascotas.
- **Dock, Mascotas y Travieso:** cada uno con su interruptor arriba (no se pueden apagar a la vez el dock y
  las mascotas). Dock: posición. Mascotas: tamaño, velocidad, casco, zona de paseo, máximo y bocadillo
  (estilo, tamaño de texto, acento y si muestra la tarea). Travieso: personaje, nivel y qué puede hacer.
- **General:** tema claro u oscuro, hooks de Claude Code, actualizaciones y restablecer.

## Integración (hooks)

Opcional y desactivada por defecto: **Ajustes → Integración → Activar**. La app añade sus hooks a
`~/.claude/settings.json` (o `$CLAUDE_CONFIG_DIR/settings.json`) y desde entonces Claude Code le avisa
de cada paso: empieza a trabajar, usa una herramienta, pide permiso, termina o se cierra.

- **Estados exactos y al momento**, en vez de deducirlos de los transcripts. Si los hooks no dicen nada
  (por ejemplo, al interrumpir con `Esc`), manda lo que se lee de los archivos, como siempre.
- **Sin mascotas fantasma:** cuando Claude Code se cierra (`SessionEnd`), la conversación desaparece.
- **Permisos desde el dock:** Permitir, Siempre o Denegar. «Siempre» guarda la regla que propone el
  propio Claude Code; si no propone ninguna, permite ese comando (o esa herramienta) hasta que acabe la
  sesión. También se pueden responder las preguntas con opciones (`AskUserQuestion` con una sola pregunta).
- **Si nadie responde en 45 s**, o si la app está cerrada o en el modo clásico de mascotas, el hook
  sale sin decidir y Claude Code pregunta en la terminal como siempre. El hook nunca bloquea ni rompe
  Claude Code: cualquier fallo es «sin decisión».

Cómo se instala: cada evento ejecuta `pet-in-windows.exe --hook` (la ruta del ejecutable instalado, en
forma `command` + `args`, sin shell; requiere Claude Code 2.1.139 o posterior). Se fusiona con lo que ya
tengas, sin tocar nada tuyo, con una copia `settings.json.pet-in-windows-<fecha>.bak` antes de cada cambio.
Es idempotente, y al desactivar se quitan solo las entradas de Pet in Windows. Si mueves o reinstalas la
app, al arrancar se actualiza la ruta.

Seguridad: el ejecutable reenvía el evento a la app por `127.0.0.1` (puerto aleatorio) con un token
aleatorio que se regenera en cada arranque y se guarda en `%APPDATA%/dev.petinwindows.app/hook-endpoint.json`,
que solo puede leer tu usuario. Sin el token, la app descarta la petición. Los textos de tus prompts no se
escriben en ningún log.

### Codex CLI

Codex puede ejecutar un programa al terminar cada turno con
[`notify`](https://developers.openai.com/codex/config-advanced#notifications) (hoy solo envía
`agent-turn-complete`, como argumento JSON). En `~/.codex/config.toml`, con la ruta de tu ejecutable
(es la que la app pone en sus entradas de `~/.claude/settings.json` al activar la integración):

```toml
notify = ['C:\Ruta\a\Pet in Windows\pet-in-windows.exe', '--hook', '--agent', 'codex']
```

Con eso la conversación aparece en el dock como «terminada» después de cada turno. Codex también tiene
hooks al estilo de Claude Code (`~/.codex/hooks.json`), pero su formato no está verificado con esta app;
de momento no se instalan solos y no hay permisos desde el dock para Codex.

### Gemini CLI

Gemini CLI tiene [hooks](https://github.com/google-gemini/gemini-cli/blob/main/docs/hooks/reference.md)
con JSON por stdin. La app entiende `SessionStart`, `BeforeAgent`, `BeforeTool`, `AfterTool`,
`AfterAgent`, `Notification` y `SessionEnd`. Hay que añadirlos a mano en `~/.gemini/settings.json`, por
ejemplo:

```json
{
  "hooks": {
    "BeforeTool": [{ "hooks": [{ "type": "command", "command": "\"C:\\Ruta\\a\\Pet in Windows\\pet-in-windows.exe\" --hook --agent gemini", "timeout": 5000 }] }],
    "AfterAgent": [{ "hooks": [{ "type": "command", "command": "\"C:\\Ruta\\a\\Pet in Windows\\pet-in-windows.exe\" --hook --agent gemini", "timeout": 5000 }] }]
  }
}
```

(y lo mismo para el resto de eventos). No está probado en Windows: `command` es una línea de shell y la
documentación no dice qué shell usa Gemini allí, así que puede que haga falta ajustar las comillas. Los
permisos de Gemini se ven en el dock («te necesita»), pero se responden en la terminal.

Cualquier otro agente que pueda ejecutar un comando con JSON por stdin (con `session_id` y
`hook_event_name` como Claude Code) puede usar `--hook --agent <nombre>`; aparecerá con origen «otro».

## Stack

- [Tauri v2](https://tauri.app) (Rust + WebView2): ventana transparente, siempre encima,
  clic-a-través e icono en la bandeja.
- `src-tauri/src/sessions.rs`: lector de sesiones → estados.
- `src-tauri/src/hooks.rs`: eventos de los hooks y su fusión con lo que lee `sessions.rs`;
  `hook_ipc.rs`: receptor local y relé `--hook`; `claude_settings.rs`: instala y quita los hooks.
- `src/art.ts`: pixel art **procedural**. El cuerpo se rasteriza (squircle, contorno, rampa de 3 tonos
  con desplazamiento de matiz, barriga y brillo), así que cualquier color funciona y el squash & stretch
  es solo cambiar el tamaño. Cara, patas, antenas, casco y pico se colocan píxel a píxel.
- `src/main.ts`: mascotas, partículas y bocadillos. `src/settings-ui.ts`: ventana de ajustes.

## Desarrollo

Requisitos: Node 20+, Rust (stable) y WebView2 (ya viene con Windows 11).

```bash
npm install
npm run tauri dev        # app real sobre la barra de tareas
npm run dev              # solo el frontend en el navegador, en modo demo
npm run tauri build      # instalador NSIS en src-tauri/target/release/bundle
```

Utilidades:

- `src-tauri/target/debug/pet-in-windows.exe --dump`: imprime en JSON los agentes que vería la app.
- `pet-in-windows.exe --hook [--agent <nombre>]`: el relé que ejecutan los hooks (lee el evento por stdin).
- `PET_DEBUG=1 npm run tauri dev`: registra la posición del cursor.
- Bandeja del sistema → **Modo demo**: mascotas falsas que van rotando entre todos los estados.
- En desarrollo (`tauri dev`) la app **no reinstala los hooks** en `~/.claude/settings.json`, para no
  apuntarlos al exe de depuración. Si quieres que lo haga: `PET_DEV_HOOKS=1 npm run tauri dev`.

#### Tests en el navegador

Con `npm run dev` abierto, añade `?test` a una página para lanzar sus pruebas guiadas, que hacen lo
que haría una persona (punteros, clics, notas, agentes falsos) y pintan el resultado en un panel:

- `http://localhost:1420/dock.html?test`: familias anidadas, «Le pregunta», subagentes y el
  interruptor de «Mostrar todas».
- `http://localhost:1420/settings.html?test`: Ajustes (dock y mascotas, personaje del travieso,
  el eco del guardado).
- `http://localhost:1420/desk.html?test`: el modo travieso (persecución, forcejeo, cogerla, notas,
  enfados y avisos de agentes).

La página tiene que estar a la vista: con la pestaña oculta el navegador para las animaciones y el
panel espera. El resultado queda en `window.__testResults`. Los tests de Rust: `cargo test` en
`src-tauri`.

### Publicar una versión

```bash
npm run set-version -- 0.2.0
git commit -am "chore: v0.2.0" && git tag v0.2.0 && git push origin HEAD v0.2.0
```

`set-version` cambia el número en `package.json`, `package-lock.json`, `Cargo.toml`, `Cargo.lock` y
`tauri.conf.json`. GitHub Actions (`.github/workflows/release.yml`) compila el instalador, lo firma
para el actualizador y lo deja con `latest.json` en una Release en borrador. Revísala y
**publícala**: las apps instaladas solo ven las releases publicadas.

### Actualizaciones automáticas

La app mira `latest.json` de la última Release al arrancar y cada 6 horas (se puede apagar en
Ajustes). Si hay versión nueva, lo dice una mascota, la bandeja ofrece **Instalar la versión… y
reiniciar** y en Ajustes → Actualizaciones está el mismo botón. Nunca se instala sin tu clic.
Solo acepta instaladores firmados con la clave del proyecto.

Preparación (una vez):

1. Genera la clave en tu PC (te pedirá una contraseña):
   ```bash
   npm run tauri signer generate -- -w ~/.tauri/pet-in-windows.key
   ```
2. Copia el contenido de `~/.tauri/pet-in-windows.key.pub` en `src-tauri/tauri.conf.json` →
   `plugins.updater.pubkey`, y súbelo.
3. En GitHub → Settings → Secrets and variables → Actions, crea `TAURI_SIGNING_PRIVATE_KEY` (el
   contenido de `~/.tauri/pet-in-windows.key`) y `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.

**Guarda la clave privada y su contraseña en un sitio seguro.** Si se pierden, las instalaciones que
ya existen no podrán actualizarse nunca más (habría que reinstalar a mano). Sin la clave, el
workflow de release se niega a compilar.

Las versiones de desarrollo (`npm run tauri dev`) no se actualizan solas; para probarlo, usa
`PET_UPDATER_DEBUG=1`.

## Ideas / hoja de ruta

- Hooks de Claude Code (`Notification`, `Stop`, `PreToolUse`…) a un endpoint local para tener el
  estado de permiso exacto.
- Clic en una mascota → enfocar la terminal o la ventana de esa sesión.
- Más temáticas originales.
- Soporte para otras IA de programación.
- Instalador firmado (certificado de código, para quitar el aviso de SmartScreen).
- Ocultarse con juegos a pantalla completa.
- Soporte multi-monitor y barra de tareas en vertical.

## Licencia

MIT
