# Unity Humanoid Viewer

A web viewer for Unity humanoid FBX characters and their animations. Pick a character, pick an animation,
and watch it play in the browser.

It comes with the 13 playable characters of *Girls' Frontline: Fire Control* and all 1,649 of their
animation clips (battle, lobby and weapon clips, plus the 22 clips the game shares between characters),
converted from the FBX files exported for Unity.

## Features

- **Characters and animations.** Choose one of 13 characters, then any of their Battle or Lobby animations,
  or a Shared one (death reactions and battle emotes).
- **Playback.** Play, pause, scrub, step frame by frame, change speed (0.1× to 2×), loop.
- **Weapons.** Each character holds her gun on the `Weapon_Socket_R` bone (PA-15 also has a left-hand pistol).
  Moving parts such as the magazine, bolt and slide play the weapon clip that belongs to the animation.
- **Faces.** Lobby clips drive the facial blend shapes. Clips without facial animation can blink.
- **Borrowed animations.** The **From** menu plays another character's animations on the current one. The body
  (Bip001 bones) is retargeted by rotation, with the hips scaled to the character's height.
- **Toon shading** close to the game's look: two-tone lighting with tinted shadows, signed-distance-field face
  shadows from the game's face maps, rim light and outlines. Options for weapon, outline, face shadow, skeleton,
  floor, turntable, light angle and brightness.
- **Your own FBX files.** **Open FBX…** or drag and drop: a model with skinned meshes becomes the character on
  stage (drop its textures along with it), and every animation is added under *Opened files*. Animations bind
  to bones by name. The Unity FBX files of this project keep the rest pose on frame 0; the viewer detects
  that and starts the clip on frame 1, as the Unity importer does. A `<Name>_Weapon@<Clip>.fbx` opened
  together with `<Name>@<Clip>.fbx` plays on the gun.
- **Links.** The address keeps the character and animation, for example
  `#c=UMP9&a=Lobby/Lobby_Emotions01` or `#c=UMP9&a=Battle/Reload&from=AK-12`.

### Keyboard

| Key       | Action                                    |
|-----------|-------------------------------------------|
| Space     | Play / pause                              |
| ← →       | Previous / next frame (Shift: 10 frames)  |
| ↑ ↓       | Previous / next animation                 |
| L         | Loop on / off                             |
| 1 2 3 4   | Camera: full body, upper body, face, side |

Drag to orbit, right-drag or Shift-drag to pan, scroll to zoom.

## Running it

The viewer is a static site with no build step. It needs to be served over HTTP (browsers block module
scripts and data loads from `file://`):

```sh
npm run serve        # or: node tools/serve.mjs [port]
```

Then open <http://localhost:8473/>. Any static file server works.

### GitHub Pages

The repository can be published as is: **Settings → Pages → Build and deployment → Deploy from a branch**,
branch `main`, folder `/ (root)`. The `data` folder is about 100 MB. `.nojekyll` turns off Jekyll processing.

## The data

| Character    | In-game ID   | Battle | Lobby | Weapon clips | Size    |
|--------------|--------------|-------:|------:|-------------:|--------:|
| AA-12        | `sg_aa12`    |     66 |    14 |           70 |  7.9 MB |
| AK-12        | `ar_ak12`    |     70 |    14 |           29 | 10.4 MB |
| M1891        | `sr_m1891`   |     59 |    14 |           57 |  7.4 MB |
| MG4          | `mg_mg4`     |     61 |    14 |           56 |  8.0 MB |
| MP7          | `smg_mp7`    |     73 |    14 |            8 |  7.6 MB |
| Nagant M1895 | `hg_m1895`   |     67 |    14 |           59 |  7.4 MB |
| OTs-14       | `ar_ots14`   |     72 |    17 |           21 |  7.9 MB |
| PA-15        | `hg_pa15`    |     62 |    13 |           71 |  8.4 MB |
| PKP          | `mg_pkp`     |     69 |    13 |           64 |  7.0 MB |
| SPAS-12      | `sg_spas12`  |     60 |    14 |            3 |  5.9 MB |
| UMP9         | `smg_ump9`   |     69 |    14 |           58 |  9.2 MB |
| Vector       | `smg_vector` |     58 |    14 |           59 |  6.0 MB |
| WA2000       | `sr_wa2000`  |     53 |    14 |           53 |  6.6 MB |
| Shared       |              |     22 |       |              |  0.8 MB |

```
data/
  manifest.json                      characters, shared clips, hip height of every skeleton
  characters/<Name>/
    character.json                   materials, weapons and the clip list
    model.glb                        the lobby model: meshes, skeleton, blend shapes
    textures/*.webp                  base colour maps and the face shadow map
    weapons/<Name>_Weapon.glb        the gun, its bones and textures/
    clips/Battle/*.uha, clips/Lobby/*.uha
    clips/Weapon/<Weapon>@<Clip>.uha weapon clip for the character clip of the same name
  common/clips/*.uha                 clips on the game's shared body skeleton
```

- **Models** are the lobby models (the most detailed in the game, about 19k–31k triangles) with one skeleton
  (the original 3ds Max Biped `Bip001` plus hair, cloth and accessory bones) and the face blend shapes. The
  geometry is indexed and keeps what the viewer draws: positions, normals, UVs (plus the second UV set of the
  face, used by the face shadow map), vertex colours, skin weights and smoothed normals for the outlines.
- **Clips** (`.uha`) are resampled at 30 fps on the game's frames (frame 0 of the FBX files, the rest pose, is
  left out). Bones that hold their rest pose for the whole clip are omitted, constant tracks keep one key, and
  the rest is quantized to 16 bits. Played on the model, every bone is within 0.14 mm of the source FBX
  (mean 0.04 mm, measured on AK-12's Reload across all 242 character and weapon bones). The format is
  described in [`js/clip-format.js`](js/clip-format.js).
- Together this is about 100 MB, against 1.5 GB of FBX files and PNG textures.

### Rebuilding it

`tools/build-data.mjs` converts the FBX export (one folder of models, one of animations) into `data/`:

```sh
npm install
node tools/build-data.mjs --models <models folder> --anims <animations folder>
```

| Option     | Meaning                                                                 |
|------------|-------------------------------------------------------------------------|
| `--models` | `<Name>/<Name>.fbx`, `<Name>_materials.json`, `Textures/`, `Weapon/`      |
| `--anims`  | `clip_list.csv`, `clip_settings.json`, `<Name>/{Battle,Lobby,Weapon}/`, `Common/` |
| `--out`    | output folder (default `data`)                                          |
| `--only`   | comma-separated characters to rebuild                                   |
| `--jobs`   | worker threads for the clips (default: CPU count − 1)                   |
| `--force`  | rebuild files that are already up to date                               |

It uses three.js's FBXLoader and GLTFExporter under Node and sharp for the textures, and only rebuilds what
changed. A full build takes about two minutes. `npm run vendor` copies the parts of three.js the page uses
into `vendor/three` after a three.js update.

## Code

| File                    | Role                                                                  |
|-------------------------|-----------------------------------------------------------------------|
| `index.html`, `css/`    | Page and layout                                                       |
| `js/main.js`            | Character and animation lists, playback controls, options, links     |
| `js/stage.js`           | Renderer, camera presets, orbit controls, floor and shadow            |
| `js/character.js`       | Loads a character and its weapons, toon materials, outlines, face rig |
| `js/toon.js`            | Toon, face shadow and outline shaders                                 |
| `js/animation.js`       | Builds three.js animation clips, retargeting between skeletons        |
| `js/clip-format.js`     | Reads `.uha` clips                                                    |
| `js/player.js`          | Shared clock for the character and weapon clips                      |
| `js/fbx-import.js`      | Opens FBX files from disk                                             |
| `tools/`                | Data build, local server, three.js vendoring                          |

Uses [three.js](https://threejs.org/) r187 (MIT), included in `vendor/three`.

## Credits

Characters, textures and animations are from *Girls' Frontline: Fire Control* and belong to Sunborn / MICA Team.
This is a fan-made viewer, not affiliated with them.
