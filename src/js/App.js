import { HemisphereLight, PerspectiveCamera, Scene } from 'three';
import { Composite, Bodies, Body, Engine, Events } from 'matter-js';
import { Animation } from './Animation.js';
import { Utility } from './Utility.js';
import { Timer } from './Timer.js';
import { Assets } from './Assets.js';
import { Interval } from './Interval.js';
import { Graphics } from './Graphics.js';
import { StorageManager } from './StorageManager.js';
import { Collision } from './Collision.js';
import { Background } from './Background.js';
import { Level } from './Level.js';
import { LevelHistory } from './LevelHistory.js';
import { Player } from './entities/Player.js';
import { Mouse } from './Mouse.js';
import { LevelEditor } from './LevelEditor.js';
import { Multiplayer } from './Multiplayer.js';
import { Network } from './Network.js';

class App {
  constructor() {
    this.window = window;
    this.document = document;
    this.BOX_SIZE = 16;
    this.screenWidth = this.window.innerWidth;
    this.screenHeight = this.window.innerHeight;
    this.engine = Engine.create();
    this.util = new Utility();
    this.state = 'home';
    this.animation = new Animation();
    this.storage = new StorageManager();
    this.collision = new Collision();
    this.player = new Player({ x: 0, y: 0, z: 0 });
    this.play = false;
    this.fov = 75; // Default 75
    this.scene = new Scene();
    this.mouse = new Mouse();

    // Set global variables for mods
    this.window.Matter = { Composite: Composite, Bodies: Bodies, Body: Body };
    
    // Set time components
    this.timer = new Timer();
    this.interval = new Interval();
    this.then = new Date().getTime();
    this.now = this.then;
    this.delta = 0;
    
    // Initialize level components
    this.assets = new Assets();
    this.level = new Level();
    this.levelHistory = new LevelHistory();
    this.scene.add(this.level);
    
    // Initialize camera
    this.camera = new PerspectiveCamera(this.fov, this.screenWidth / this.screenHeight, 1, 2000);
    this.camera.tilt = 0;
    this.camera.position.x = 0;
    this.camera.position.y = 0;
    this.camera.position.zDefault = 180;
    this.camera.position.z = this.camera.position.zDefault;

    // Disable automatic matrix world updates for performance
    this.scene.matrixWorldAutoUpdate = false;

    // Add lighting to scene
    this.light = new HemisphereLight('#ffffff', '#000000', 1 * Math.PI); // PI was added after three.js r155
    this.light.position.set(0.25, 0.5, 1);
    this.scene.add(this.light);
    this.light.updateMatrixWorld();

    // Add background to scene
    this.background = new Background();
    this.scene.add(this.background);

    // Initialize network
    this.network = new Network();
    this.multiplayer = new Multiplayer(this.network);
    this.scene.add(this.multiplayer.players);

    // Initialize events
    this.eventRenderUpdated = new CustomEvent('renderUpdated', { detail: { delta: 0, alpha: 0 } });
    this.eventEngineUpdated = new CustomEvent('engineUpdated', { detail: { delay: 0, engine: this.engine } });
    this.eventCameraUpdated = new CustomEvent('cameraUpdated', { detail: this.camera });
  }

  async init(canvas, callback = function(){}) {
    // Set version
    fetch('./manifest.json')
      .then(response => response.json())
      .then(data => this.version = data.version);

    // Initialize graphics
    this.graphics = new Graphics(canvas);
    this.graphics.setCamera(this.camera);
    this.graphics.setScene(this.scene);
    this.graphics.setSelectedObjects([this.level]);
    
    // Initialize level editor
    this.levelEditor = new LevelEditor(this.camera, canvas);
    this.scene.add(this.levelEditor.controlsTransform.getHelper());
    this.scene.add(this.levelEditor.controlsPutty.getHelper());

    // Add event listeners
    this.canvas = canvas;
    this.canvas.classList.add('hidden'); // Default hidden with CSS
    this.canvas.addEventListener('contextmenu', function (e) { e.preventDefault(); }, false);
    this.canvas.addEventListener('pointerdown', function(e){ this.mouse.mouseDown(e); }.bind(this), false);
    this.canvas.addEventListener('pointermove', function(e){ this.mouse.mouseMove(e); }.bind(this), false);
    this.canvas.addEventListener('pointerup', function(e){ this.mouse.mouseUp(e); }.bind(this), false);
    this.canvas.addEventListener('wheel', function(e){ this.mouse.wheel(e); }.bind(this), false);
    this.window.addEventListener('resize', function(e) { this.resizeWindow(e); }.bind(this));
    this.window.addEventListener('message', e => this.onMessage(e));
    Events.on(this.engine, 'collisionStart', function(e) { this.collision.checkPlayerCollision(e); }.bind(this));
    
    // Load assets, then load game
    this.assets.load(function() {
      this.load(callback);
      this.updateSettings(null); // Update settings
    }.bind(this));
  }

  load(callback = function(){}) {
    var storageSettings = this.storage.getSettings();

    // Start music
    this.assets.audio.play(storageSettings.music, { queue: true });

    // Initialize background with model
    this.background.setTarget(this.player);
    this.background.init();

    // Start game loop
    this.resizeWindow(null);

    // Add physics & render loops
    this.interval.add(loop => this.updateEngine(loop), 1000 / 60);
    this.interval.add(loop => this.updateRender(loop));
    this.interval.add(loop => this.updateNetwork(loop), 1000 / 8);
    this.multiplayer.setTick(8);
    this.interval.start();

    // Run game callback
    callback();
  }

  updateEngine({ delay }) {
    // Update engine to loop engine rate
    if (this.play == true) {
      // Update player object
      this.player.updateControls();
      this.player.updateForce();
      this.player.renderSpeed(this);
      this.player.updateRope();

      // Update world engine
      Engine.update(this.engine, delay);

      // Dispatch engine event
      this.eventEngineUpdated.detail.delay = delay;
      window.dispatchEvent(this.eventEngineUpdated);
    }
  }

  updateRender({ delta, alpha }) {
    // Isolate render errors so one failing step doesn't skip the draw call
    if (this.play == true) {
      try {
        this.updateRenderObjects(delta, alpha);
      }
      catch (error) {
        console.error(error);
      }
      this.graphics.update(delta);

      // Dispatch render event
      this.eventRenderUpdated.detail.delta = delta;
      this.eventRenderUpdated.detail.alpha = alpha;
      window.dispatchEvent(this.eventRenderUpdated);
    }

    // Update network animations (tweens)
    this.multiplayer.render(delta, alpha);
    this.multiplayer.players.updateMatrixWorld();
  }

  updateRenderObjects(delta, alpha) {
    // Update from new position
    this.updateChildren(delta, alpha);
    this.updateCamera();
    this.timer.render();

    // Update game objects
    this.player.updateMatrixWorld();
    this.player.renderRope(alpha);
    this.background.update(delta, alpha, app.motion == false);
    this.background.updateMatrixWorld();
    this.animation.update(delta, alpha);
  }

  updateChildren(delta, alpha) {
    // Loop through all children and update all 3D objects
    var index = this.level.children.length - 1;
    while (index >= 0) {
      var child = this.level.children[index];

      // Update child if it has a collision box (skip static objects as they don't move)
      if (child.body != null && child.isFrozen() == false && child.isStatic() == false) {
        child.update(delta, alpha);
        child.updateMatrixWorld();
      }
      index--; // Update iterator
    }
  }

  updateNetwork({ delta, alpha }) {
    // Update network
    this.multiplayer.update(delta, alpha);
  }

  resizeWindow(e) {
    var screenWidth = this.window.innerWidth;
    var screenHeight = this.window.innerHeight;
    this.camera.aspect = screenWidth / screenHeight;
    this.camera.updateProjectionMatrix();
    this.graphics.setSize(screenWidth, screenHeight);
  }

  resetScene() {
    app.camera.position.z = app.camera.position.zDefault;
    this.player.removeRope();
    this.level.removeParticles();
    this.level.resetLevel();
    this.updateRender({ delta: 0, alpha: 0 }, 0);
    window.dispatchEvent(new CustomEvent('setSelectedObject'));
  }

  updateCamera() {
    this.camera.position.x = this.player.position.x;
    this.camera.position.y = this.player.position.y + this.camera.tilt;
    this.camera.updateMatrixWorld();

    // Dispatch render event
    window.dispatchEvent(this.eventCameraUpdated);
  }

  updateSettings(settings) {
    // Compare new settings with local storage
    var storageSettings = this.storage.getSettings();
    if (settings == null) settings = storageSettings;
    
    // Add missing keys from storage
    Object.keys(storageSettings).forEach(function (key) {
      if (settings[key] == null) {
        settings[key] = storageSettings[key];
      }
    });
    
    // Update application from settings
    this.assets.audio.setMasterVolume(settings.volume, 'master');
    this.assets.audio.setMasterVolume(settings.volumeEffects, 'effects');
    this.assets.audio.setMasterVolume(settings.volumeMusic, 'music');
    this.updateQuality(settings.quality);
    this.mouse.setSnap(settings.snap);
    this.player.setSkin(settings.skin);
    this.player.setInputBuffer(settings.buffer);
    this.storage.setSettings(settings); // Store locally
    this.updateCameraMotion(settings.motion);
    this.updateCameraZoom(settings.zoom);
    window.dispatchEvent(new CustomEvent('updateStatsVisibility'));
    window.dispatchEvent(new CustomEvent('updateScale', { detail: settings.scale }));
  }

  updateGravity(angle) { // between -1, and 1 directionally
    var vector = this.util.getVectorFromAngle(angle);
    var gravity = app.engine.world.gravity;
    var scale = 1;
    gravity.x = vector.x;
    gravity.y = vector.y;

    // Animate camera
    if (angle != null && app.motion == true) {
      angle *= -1;
      if (angle < 0) app.camera.rotation.z = (app.camera.rotation.z - (Math.PI * 2)) % (Math.PI * 2);
      scale = (Math.abs((angle + Math.PI) % (Math.PI)) / (Math.PI / 2)) + 1; // 0deg = 1, 90deg = 2
      app.animation.tween({ object: app.camera.rotation, to: { z: angle }, duration: 250 }).start();
      app.background.animateScale(scale);
    }
    else {
      app.camera.rotation.z = 0;
      app.background.animateScale(1);
    }
  }

  updateQuality(quality) {
    if (quality <= 0) quality = 1;
    this.graphics.setPixelRatio(this.window.devicePixelRatio / (10 / quality));
    //a.graphics.smaaPass.enabled = (quality == 10); // Enable if max graphics
  }

  updateCameraMotion(motion) {
    app.motion = motion;
  }

  saveOrbitState() {
    // Keep the game camera perpendicular while preserving z tilt from gravity.
    if (this.state == 'level-editor') {
      this.camera.rotation.x = 0;
      this.camera.rotation.y = 0;
      this.camera.updateMatrixWorld();
      this.levelEditor.controlsOrbit.target.copy(this.player.position);
      this.levelEditor.controlsOrbit.saveState();
    }
  }

  updateCameraZoom(zoom) {
    // Skip camera update if level has a locked zoom
    if (this.level.zoom !== undefined) return;
    this.camera.position.zDefault = zoom;
    this.camera.position.z = zoom;
    this.saveOrbitState();
    this.graphics.render();
  }

  exitCampaign() {
    app.play = false;
    app.resetScene();
    app.level.clearLevel();
    app.player.removeCheckpoint();
    app.player.setPosition({ x: 0, y: 0, z: 0 });
    window.dispatchEvent(new CustomEvent('setPage', { detail: 'level-picker' }));
    window.dispatchEvent(new CustomEvent('closePopup'));
  }

  startLevel() {
    app.play = true;
    app.timer.start();

    // Adjust camera zoom
    if (app.level.zoom) {
      app.camera.position.zDefault = app.level.zoom;
      app.camera.position.z = app.level.zoom;
      app.saveOrbitState();
    }

    // Play jump sound
    this.assets.audio.play('jump');
  }

  onMessage = e => {
    const { type, ...args } = e.data;
    if (app[type]) {
      // Run app function with arguments
      const options = Array.isArray(args.detail) ? [...args.detail] : [args.detail];
      app[type](...options);
    }
    else {
      // Dispatch custom event
      window.dispatchEvent(new CustomEvent(type, args));
    }
  }

  async playLevel(options) {
    // Resolve missing JSON data
    if (options.json == null) {
      // Resolve missing path by title
      if (options.path == null) {
        options.path = './json/levels/' + options.title + '.json';
      }
  
      // Fetch level json data
      try {
        // Encode the file name
        const pathArray = options.path.split('/');
        const fileName = pathArray.pop();
        const encodedPath = pathArray.join('/') + '/' + encodeURIComponent(fileName);

        // Fetch and parse JSON
        const response = await fetch(encodedPath);
        options.json = await response.json();
      }
      catch (error) {
        console.error(error);
      }
    }

    // Load level if json exists
    if (options.json) {
      var storageSettings = this.storage.getSettings();
      var title = options.json.name;
      var description = this.level.getDescriptionByTitle(title)
      var author = this.level.getAuthorByTitle(title);
      var theme = this.level.getTheme(options.json.theme);
      var zoom = options.json.zoom || app.camera.position.zDefault;
      if (theme == null) theme = this.level.getPackTheme(title);
      if (storageSettings.theme == 'origin' || theme == null) theme = app.level.getTheme('classic');
      app.level.entityFactory.color = theme.color;
      app.camera.position.z = zoom;
      app.camera.position.zDefault = zoom;

      // Set optional fog
      if (theme.fog) {
        app.graphics.fog.color.set(theme.fog.color);
        app.graphics.fog.near = theme.fog.near || 0.01;
        app.graphics.fog.far = theme.fog.far || 240;
      }
      else {
        app.graphics.fog.color.set('#ffffff');
        app.graphics.fog.near = app.graphics.fog.far = 9999;
      }

      app.background.setTheme(theme.model);
      app.updateGravity();
      app.play = true;
      app.timer.reset();
      app.level.clearLevel();
      app.level.importFromJSON(options.json);
      app.level.publishedFileId = options.publishedFileId; // Steam level ID
      app.saveOrbitState();
      app.background.visible = true;
      app.startLevel();
      app.resetScene();

      // Dispatch level start event
      window.dispatchEvent(new CustomEvent('levelStart', {
        detail: {
          title: title,
          description: description
        }
      }));
      
      // Send event to show credits
      setTimeout(function() {
        if (author) {
          window.dispatchEvent(new CustomEvent('setCredit', { detail: { text: 'Level by ' + author }}));
        }
      }, 500);
    }

    // Return level existence state
    return options.json;
  }

  pauseLevel() {
    app.timer.pause();
    app.play = false;
  }

  resumeLevel() {
    app.timer.resume();
    app.play = true;
    window.dispatchEvent(new CustomEvent('closePopup'));
  }

  showCanvas() {
    app.canvas.classList.remove('hidden');
  }

  hideCanvas() {
    app.canvas.classList.add('hidden');
  }

  isInputBufferValid() {
    var settings = app.storage.getSettings();
    var inputBufferIsDisabled = settings.buffer === 0;
    return inputBufferIsDisabled;
  }

  isDebugValid() {
    var settings = app.storage.getSettings();
    var debugIsDisabled = settings.debug === false;
    return debugIsDisabled;
  }

  isZoomValid() {
    var zoom = app.camera.position.z;
    var zoomIsValid = app.level.zoom ? (zoom == app.level.zoom) : (zoom == 180);
    return zoomIsValid;
  }

  isVerified() {
    return this.isInputBufferValid() && this.isDebugValid() && this.isZoomValid();
  }
}

export { App };