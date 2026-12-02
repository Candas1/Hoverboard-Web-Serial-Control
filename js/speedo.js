class Speedo {
  constructor(cnv) {
    this.cnv = cnv;
    this.ctx = cnv.getContext('2d');
    this.direction = 1;
    this.autolimit = true;
    this.speedometer = [];

    // Dials (rings, ticks, labels) are drawn once on this canvas, then copied at each frame
    this.dialCnv = document.createElement('canvas');
    this.dialCtx = this.dialCnv.getContext('2d');
    this.dialsChanged = true;

    // Needles move smoothly towards the received value, redrawn at the screen refresh rate
    this.smoothing = 80; // time constant in ms
    this.animating = false;
    this.frameCallback = this.frame.bind(this);

    // When the phone is rotated, each dial turns and moves to its new place
    this.transition = null;
    this.transitionDuration = 1200; // ms

    // When the screen can be locked in landscape (installed app), the screen does not rotate:
    // the dials turn by quarter turns, following the gravity measured by the accelerometer
    this.dialAngle = 0; // radians, multiple of PI/2
    // Turn of the dial places: follows the quarter turns, but not the half turns
    // (on a half turn each dial turns around its own center and stays in place)
    this.placeAngle = 0;
    this.gravity = {x: 0, y: 0};
    this.gravityOn = false;
    this.motionCallback = this.onMotion.bind(this);
    this.color = { blue:{},orange:{},red:{},green:{},purple:{}};
        
    // Blue
    this.color.blue.color1 = '#00b8fe';
    this.color.blue.color2 = '#41dcf4';

    // Purple
    this.color.purple.color1 = '#9900cc';
    this.color.purple.color2 = '#cc00cc';
    
    // Green
    this.color.green.color1 = '#33cc33';
    this.color.green.color2 = '#00ff00';
    
    // Orange
    this.color.orange.color1 = '#f7b733';
    this.color.orange.color2 = '#fc4a1a';

    // Red
    this.color.red.color1 = '#fc4a1a';
    this.color.red.color2 = '#fa1402';

    this.speedometer = {
      "speedKMH":{name:"speedKMH",x:0,y:0,r:0,value:0,min:0   ,max:60  ,step:12,start:155,end:385,decimal:0,icon:""  ,unit:"km/h",display:"big"  ,labels:true ,ticks:true,color:"blue"},
      "cmd2"    :{name:"cmd2"    ,x:0,y:0,r:0,value:0,min:0   ,max:1000 ,step:4,start:125,end:55 ,decimal:0,icon:""  ,unit:""    ,display:"none" ,labels:false,ticks:true,color:"orange"},
      "speedRPM":{name:"speedRPM",x:0,y:0,r:0,value:0,min:0   ,max:1200,step:12,start:155,end:385,decimal:0,icon:""  ,unit:"rpm" ,display:"big"  ,labels:true ,ticks:true,color:[{name:"blue",from:0,to:750},{name:"purple",from:750,to:1200}]},
      "batV"    :{name:"batV"    ,x:0,y:0,r:0,value:0,min:32  ,max:42  ,step:10,start:125,end:55 ,decimal:1,icon:"🔋",unit:"V"   ,display:"small",labels:true ,ticks:true,color:[{name:"red",from:0,to:36},{name:"orange",from:36,to:38},{name:"green",from:38,to:42}]},
      "DCLink"  :{name:"DCLink"  ,x:0,y:0,r:0,value:0,min:-30 ,max:30  ,step:12,start:155,end:385,decimal:1,icon:""  ,unit:"A"   ,display:"big"  ,labels:true ,ticks:true,color:[{name:"red",from:-30,to:-20},{name:"orange",from:-20,to:-10},{name:"green",from:-10,to:0},{name:"green",from:0,to:10},{name:"orange",from:10,to:20},{name:"red",from:20,to:30}]},
      "temp"    :{name:"temp"    ,x:0,y:0,r:0,value:0,min:25  ,max:55  ,step:6 ,start:125,end:55 ,decimal:1,icon:"🌡",unit:"°"   ,display:"small",labels:true ,ticks:true,color:[{name:"green",from:0,to:35.8},{name:"orange",from:35.8,to:48.9},{name:"red",from:48.9,to:55}]},
    };
    for (let key in this.speedometer) this.speedometer[key].target = this.speedometer[key].value;
    this.initCanvas();

    // Update screen if new data   
    telemetry.addEventListener("update", this.update.bind(this), false);
  }

  initCanvas(angleTimeout){
    // Size of the canvas on the screen, so the image is not stretched.
    // When the canvas is hidden (size 0), use its container.
    let width = this.cnv.clientWidth || this.cnv.parentElement.clientWidth;
    let height = this.cnv.clientHeight || this.cnv.parentElement.clientHeight;
    let angle = this.screenAngle();
    let sizeChanged = (width != this.cnv.width || height != this.cnv.height);
    let rotated = (view == "speedo" && this.cnv.width > 0 && this.cnv.height > 0 &&
                   (width > height) != (this.cnv.width > this.cnv.height));

    // The resize and the screen angle can come in two events, in any order.
    // Resize first: keep the old image (not stretched, see object-fit in the css) until the
    // angle comes, so the animation starts directly with the right turn. 300 ms at most:
    // the angle never changes when a desktop window is resized.
    if (rotated && !this.transition && angle == this.layoutAngle && !angleTimeout){
      if (!this.angleTimer) this.angleTimer = setTimeout(() => { this.angleTimer = null; this.initCanvas(true); }, 300);
      return;
    }
    clearTimeout(this.angleTimer);
    this.angleTimer = null;

    // Phone rotated while the Dash is displayed: animate from the old layout
    if (rotated) this.startTransition(width, height);
    if (this.transition && angle != this.transition.angle){
      this.setTransitionStart(angle);
    }
    // Angle of the current layout: kept if only the angle came yet
    if (sizeChanged || this.transition || view != "speedo") this.layoutAngle = angle;

    this.cnv.width = width;
    this.cnv.height = height;

    this.layout();
    this.dialsChanged = true;
    this.display();
  }

  layout(){
    // Size of the screen as the user sees it: width and height swapped when the dials are turned by 90 degrees
    let turned = Math.abs(Math.sin(this.placeAngle)) > 0.5;
    let width  = turned ? this.cnv.height : this.cnv.width;
    let height = turned ? this.cnv.width  : this.cnv.height;
    let s = this.speedometer;

    // Layout from the screen shape: screen.orientation can still be the old one during a resize event
    if (width > height){
      s.batV.x = s.speedRPM.x = width/2;
      s.batV.y = s.speedRPM.y = height/2;
      s.batV.r = s.speedRPM.r = height/2.5;

      s.cmd2.x = s.speedKMH.x = (s.speedRPM.x - s.speedRPM.r) /2;
      s.cmd2.y = s.speedKMH.y = height/2;
      s.cmd2.r = s.speedKMH.r = s.speedRPM.r/1.5;

      s.temp.x = s.DCLink.x = width - (s.speedRPM.x - s.speedRPM.r) /2;
      s.temp.y = s.DCLink.y = height/2;
      s.temp.r = s.DCLink.r = s.speedRPM.r/1.5;
    }else{
      s.batV.x = s.speedRPM.x = width/2;
      s.batV.y = s.speedRPM.y = height/2;
      s.batV.r = s.speedRPM.r = height/5;

      s.cmd2.x = s.speedKMH.x = width/2;
      s.cmd2.y = s.speedKMH.y = (s.speedRPM.y - s.speedRPM.r) /2;
      s.cmd2.r = s.speedKMH.r = s.speedRPM.r/1.5;

      s.temp.x = s.DCLink.x = width/2;
      s.temp.y = s.DCLink.y = height - (s.speedRPM.y - s.speedRPM.r) /2;
      s.temp.r = s.DCLink.r = s.speedRPM.r/1.5;
    }

    // Turn this layout by placeAngle around the center of the canvas, and each dial by dialAngle
    let [cos, sin] = [Math.cos(this.placeAngle), Math.sin(this.placeAngle)];
    for (let key in s){
      let dx = s[key].x - width/2;
      let dy = s[key].y - height/2;
      s[key].x = this.cnv.width/2  + dx * cos - dy * sin;
      s[key].y = this.cnv.height/2 + dx * sin + dy * cos;
      s[key].angle = this.dialAngle;
    }
  }

  enterView(){
    // Lock the screen in landscape: works only when the page is fullscreen (installed app).
    // Otherwise the screen keeps rotating and the dials follow it as before.
    if (!window.screen.orientation || !window.screen.orientation.lock) return;
    window.screen.orientation.lock("landscape-primary").then(() => {
      this.gravityOn = true;
      window.addEventListener("devicemotion", this.motionCallback);
    }).catch(() => {});
  }

  leaveView(){
    if (!this.gravityOn) return;
    this.gravityOn = false;
    window.removeEventListener("devicemotion", this.motionCallback);
    window.screen.orientation.unlock();
    this.dialAngle = this.placeAngle = 0;
    this.layout();
    this.dialsChanged = true;
  }

  onMotion(event){
    let a = event.accelerationIncludingGravity;
    if (!a || a.x === null || a.y === null) return;
    // Low-pass filter: keep the gravity, remove the shakes
    this.gravity.x = 0.8 * this.gravity.x + 0.2 * a.x;
    this.gravity.y = 0.8 * this.gravity.y + 0.2 * a.y;
    // Phone lying flat: gravity is not in the screen plane, keep the current orientation
    if (Math.hypot(this.gravity.x, this.gravity.y) < 5) return;

    // Direction of "up" on the screen: from the phone axes (x right, y up when held in portrait),
    // minus the rotation of the screen content (90 degrees in landscape-primary)
    let up = Math.atan2(this.gravity.x, this.gravity.y) - this.screenAngle() * Math.PI / 180;
    // Turn by a quarter turn only when "up" is clearly closer to another quarter (20 degree margin)
    let quarter = Math.PI / 2;
    let difference = this.normalizeAngle(up - this.dialAngle);
    if (Math.abs(difference) > quarter / 2 + 20 * Math.PI / 180){
      this.setDialAngle(this.normalizeAngle(Math.round(up / quarter) * quarter), Math.sign(difference));
    }
  }

  normalizeAngle(angle){
    // Same angle between -PI and PI
    return angle - 2 * Math.PI * Math.round(angle / (2 * Math.PI));
  }

  setDialAngle(angle, direction){
    if (angle == this.dialAngle) return;
    // Animate from the current layout (the screen itself does not rotate).
    // direction (+1 or -1): way the phone was turned, used for a half turn
    this.startTransition(this.cnv.width, this.cnv.height);
    this.transition.direction = direction;
    // Quarter turn: the dial places turn too. Half turn: they stay, each dial turns in place.
    let turn = this.normalizeAngle(angle - this.dialAngle);
    this.transition.placeTurn = (Math.abs(Math.abs(turn) - Math.PI) < 0.01) ? 0 : turn;
    this.placeAngle = this.normalizeAngle(this.placeAngle + this.transition.placeTurn);
    this.dialAngle = angle;
    this.layout();
    this.dialsChanged = true;
    this.display();
  }

  setValue(key,value){
    if (key in this.speedometer){
      // The needle moves to this target value in frame()
      this.speedometer[key].target = Number(value);
      if (this.autolimit){
        // Adjust limits automatically
        if (value > this.speedometer[key].max || value < this.speedometer[key].min) this.dialsChanged = true;
        this.speedometer[key].max = Math.max(this.speedometer[key].max,value);
        this.speedometer[key].min = Math.min(this.speedometer[key].min,value);
        if (Array.isArray(this.speedometer[key].color)){
          this.speedometer[key].color[0].from = this.speedometer[key].min;
          this.speedometer[key].color[this.speedometer[key].color.length-1].to = this.speedometer[key].max;
        }
      }
    }
  }

  update(event){
    if (this.demo && event !== undefined){
      // Cancel demo mode
      this.runDemo();
    }

    if (this.demo){
      let switchDir = false;
      let step = 100;
      // In demo mode, loop through value range of each speedometer
      for(let key in this.speedometer){
        this.setValue(key,this.speedometer[key].target + (this.speedometer[key].max-this.speedometer[key].min)/step * this.direction);
        if ((this.speedometer[key].target <= this.speedometer[key].min) ||
            (this.speedometer[key].target >= this.speedometer[key].max)){
          switchDir = true;
        }
      }
      if (switchDir) this.direction *= -1;
    }else{
      // Update speedometers with telemetry data
      for(let key in telemetry){
        this.setValue(key,telemetry[key]);
      }
    }

    this.startAnimation();
  }

  screenAngle(){
    // Angle of the screen content in degrees, 0 if unknown
    if (window.screen.orientation) return window.screen.orientation.angle;
    return window.orientation || 0;
  }

  startTransition(width, height){
    // Keep the old layout, the start of the animation is computed from it
    let old = {};
    for (let key in this.speedometer){
      let speedo = this.speedometer[key];
      old[key] = {x: speedo.x, y: speedo.y, r: speedo.r, angle: speedo.angle};
    }
    this.transition = {old: old, oldAngle: this.layoutAngle,
                       oldWidth: this.cnv.width, oldHeight: this.cnv.height,
                       width: width, height: height};
    this.setTransitionStart(this.screenAngle());
    this.startAnimation();
  }

  setTransitionStart(angle){
    // Each dial starts where the old layout is seen after rotating the phone:
    // the old layout turned by the screen rotation, around the center of the canvas.
    let tr = this.transition;
    tr.angle = angle;
    tr.start = performance.now();
    tr.progress = 0;

    // Screen rotation between -180 and 180 degrees (0 -> 270 is a -90 rotation)
    let rotation = ((angle - tr.oldAngle) % 360 + 540) % 360 - 180;
    let turn = -rotation * Math.PI / 180; // 0 if not known yet: dials only move
    // The short side of the screen stays the same physical edge: scale the old layout
    // with it (CSS pixels change size when the page zoom changes with the orientation)
    let scale = Math.min(tr.width, tr.height) / Math.min(tr.oldWidth, tr.oldHeight);
    tr.from = {};
    for (let key in tr.old){
      let dx = (tr.old[key].x - tr.oldWidth / 2) * scale;
      let dy = (tr.old[key].y - tr.oldHeight / 2) * scale;
      tr.from[key] = {x: tr.width / 2 + dx * Math.cos(turn) - dy * Math.sin(turn),
                      y: tr.height / 2 + dx * Math.sin(turn) + dy * Math.cos(turn),
                      r: tr.old[key].r * scale,
                      angle: turn + tr.old[key].angle};
    }
  }

  startAnimation(){
    // Redraw at the next screen refresh, if not already animating
    if (this.animating || view != "speedo") return;
    this.animating = true;
    this.lastFrame = performance.now();
    requestAnimationFrame(this.frameCallback);
  }

  frame(now){
    // Move each needle towards its target: a fraction of the distance, depending on the time since the last frame
    let fraction = 1 - Math.exp(-(now - this.lastFrame) / this.smoothing);
    this.lastFrame = now;
    let moving = false;
    for (let key in this.speedometer){
      let speedo = this.speedometer[key];
      let distance = speedo.target - speedo.value;
      if (Math.abs(distance) > (speedo.max - speedo.min) / 10000){
        speedo.value += distance * fraction;
        moving = true;
      }else{
        speedo.value = speedo.target;
      }
    }

    if (this.transition){
      this.transition.progress = Math.min(1, (now - this.transition.start) / this.transitionDuration);
      if (this.transition.progress >= 1) this.transition = null;
    }

    this.display();

    // Keep animating while a needle or a dial moves, stop otherwise to save battery
    if ((moving || this.transition) && view == "speedo"){
      requestAnimationFrame(this.frameCallback);
    }else{
      this.animating = false;
    }
  }

  runDemo(){
    this.demo = !this.demo;

    this.direction = 1;
    // Initialize dials
    for(let key in this.speedometer){
      this.setValue(key,!this.demo?0:this.speedometer[key].min);
    }
    this.autolimit = !this.demo;
  }

  display(){
    if (this.transition){
      this.displayTransition();
      return;
    }
    if (this.dialsChanged) this.drawDials();

    // Copy the dials, then draw the values
    this.ctx.shadowBlur = 0;
    this.ctx.drawImage(this.dialCnv, 0, 0);
    for (let key in this.speedometer){
      let speedo = this.speedometer[key];
      this.drawAt(speedo, this.drawValue, speedo.x, speedo.y, speedo.r, speedo.angle);
    }
  }

  displayTransition(){
    // Dials move, so they are drawn directly instead of copied from dialCnv
    let t = this.transition.progress;
    let ease = t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t);
    this.ctx.shadowBlur = 0;
    this.ctx.fillStyle = "black";
    this.ctx.fillRect(0, 0, this.cnv.width, this.cnv.height);

    let cx = this.cnv.width / 2;
    let cy = this.cnv.height / 2;

    // Same order as display(): all dials, then all values
    for (let draw of [this.drawDial, this.drawValue]){
      for (let key in this.speedometer){
        let speedo = this.speedometer[key];
        let from = this.transition.from[key];
        // Shortest turn from the start angle to the final angle.
        // Half turn: turn the way the phone was turned.
        let turn = this.normalizeAngle(speedo.angle - from.angle);
        if (Math.abs(Math.abs(turn) - Math.PI) < 0.01 && this.transition.direction){
          turn = Math.PI * this.transition.direction;
        }

        // Move around the center of the screen, turning like the dial places, so the dials
        // turn together instead of crossing each other (angle and distance from the center)
        let placeTurn = (this.transition.placeTurn !== undefined) ? this.transition.placeTurn : turn;
        let angleFrom = Math.atan2(from.y - cy, from.x - cx);
        let angleTo   = Math.atan2(speedo.y - cy, speedo.x - cx);
        let distFrom  = Math.hypot(from.x - cx, from.y - cy);
        let distTo    = Math.hypot(speedo.x - cx, speedo.y - cy);
        let move  = placeTurn + this.normalizeAngle(angleTo - angleFrom - placeTurn);
        let angle = angleFrom + move * ease;
        let dist  = distFrom + (distTo - distFrom) * ease;

        this.drawAt(speedo, draw,
                    cx + dist * Math.cos(angle),
                    cy + dist * Math.sin(angle),
                    from.r + (speedo.r - from.r) * ease,
                    from.angle + turn * ease);
      }
    }
  }

  drawAt(speedo, draw, x, y, r, angle){
    // Draw the dial around (0,0) with the size r, then move it to (x,y) and turn it
    let [x0, y0, r0] = [speedo.x, speedo.y, speedo.r];
    this.ctx.save();
    this.ctx.translate(x, y);
    this.ctx.rotate(angle);
    [speedo.x, speedo.y, speedo.r] = [0, 0, r];
    draw.call(this, speedo);
    [speedo.x, speedo.y, speedo.r] = [x0, y0, r0];
    this.ctx.restore();
  }

  drawDials(){
    // Draw the parts that do not depend on the value on dialCnv.
    // The drawing functions use this.ctx, so it points to dialCtx meanwhile.
    this.dialCnv.width = this.cnv.width;
    this.dialCnv.height = this.cnv.height;
    let screenCtx = this.ctx;
    this.ctx = this.dialCtx;

    this.ctx.fillStyle ="black";
    this.ctx.fillRect(0, 0, this.cnv.width, this.cnv.height);
    for (let key in this.speedometer){
      let speedo = this.speedometer[key];
      this.drawAt(speedo, this.drawDial, speedo.x, speedo.y, speedo.r, speedo.angle);
    }

    this.ctx = screenCtx;
    this.dialsChanged = false;
  }

  drawNeedle(speedo,color) {
    let rotation = this.calcAngle(speedo,Math.min(speedo.value,speedo.max));
    this.ctx.shadowBlur = 10;
    this.ctx.shadowColor = this.color[color].color1;
    this.ctx.strokeStyle = this.color[color].color1;
    this.ctx.lineWidth = 2;
    this.ctx.save();
    this.ctx.translate(speedo.x, speedo.y);
    this.ctx.rotate(rotation);
    this.ctx.strokeRect(speedo.r/2.28, -1 / 2, speedo.r/1.8, 1);
    this.ctx.restore();
  }

  drawTick(speedo,rotation, width, speed) {
    this.ctx.lineWidth = width;
    
    if (speedo.ticks){
      this.ctx.save();
      this.ctx.translate(speedo.x, speedo.y);
      this.ctx.rotate(rotation);
      this.ctx.strokeStyle = "#333";
      this.ctx.fillStyle = "#333";
      this.ctx.strokeRect(speedo.r/1.14, -1 / 2, speedo.r/10, 1);
      this.ctx.restore();
    }

    if (speedo.labels){
      if (speed != ""){
        let x = (speedo.x + speedo.r/1.4 * Math.cos(rotation));
        let y = (speedo.y + speedo.r/1.4 * Math.sin(rotation));
        let fontsize = speedo.r / 10;
        this.ctx.font = fontsize + "px MuseoSans_900-webfont";
        this.ctx.fillText(Math.round(speed), x, y);
      }
    }
  }

  calcAngle(speedo, val) {
    let x = (val-speedo.min) / (speedo.max-speedo.min);
    let degree = (speedo.end - speedo.start) * (x) + speedo.start;
    let radian = Math.min(degree,speedo.end > speedo.start ? speedo.end : speedo.start) * (Math.PI / 180);
    return radian;
  }

  getGradient(color, speedo){
    // From the bottom to the top of the dial
    let gradient = this.ctx.createLinearGradient(0, speedo.y + speedo.r, 0, speedo.y - speedo.r);
    gradient.addColorStop(0,this.color[color].color1);
    gradient.addColorStop(1,this.color[color].color2);
    return gradient;
  }

  drawArc(speedo,start,end,color){
    this.ctx.beginPath();
    this.ctx.lineWidth = speedo.r/10;
    this.ctx.shadowBlur = 20;
    this.ctx.shadowColor = this.color[color].color2;
    this.ctx.strokeStyle = this.getGradient(color, speedo);
    let startA = this.calcAngle(speedo,start);
    let endA   = this.calcAngle(speedo,end);  
    this.ctx.arc(speedo.x, 
                 speedo.y, 
                 speedo.r/1.05,
                 startA<endA?startA:endA,
                 startA<endA?endA:startA,
                 false);
    this.ctx.stroke();
  }

  drawDial(speedo) {
    this.ctx.shadowBlur = 0;
    this.ctx.strokeStyle = "#333";

    // Outer Ring
    if (speedo.display =="big"){
      this.ctx.beginPath();
      this.ctx.lineWidth = 2;
      this.ctx.arc(speedo.x, speedo.y, speedo.r, 0, 2 * Math.PI);
      this.ctx.stroke();
      
      this.ctx.fillStyle = "black";
      this.ctx.beginPath();
      this.ctx.arc(speedo.x, speedo.y, speedo.r * 0.99, 0, 2 * Math.PI);
      this.ctx.fill();
    }

    this.ctx.strokeStyle = "#333";
    // Inner Ring
    this.ctx.beginPath();
    this.ctx.lineWidth = 10;
    this.ctx.arc(speedo.x, speedo.y, speedo.r/2.5, 0, 2 * Math.PI);
    this.ctx.stroke();

    this.ctx.fillStyle = "#FFF";
    this.ctx.textAlign = "center";
    // Ticks and labels 
    for (let i = 0; i <= speedo.step ; i++ ){
      let step = speedo.min + i * Math.round((speedo.max-speedo.min)/speedo.step);
      let sliceEnd = this.calcAngle(speedo,step);
      this.drawTick(speedo,sliceEnd, i % 2 == 0 ? 3 : 1, i % 2 == 0 ? step.toString() : '');
    }
  }

  drawValue(speedo) {
    this.ctx.shadowBlur = 0;
    this.ctx.fillStyle = "#FFF";
    if (speedo.display !="none"){  
      if (speedo.display =="big"){
        // Value
        let fontsize1 = speedo.r / 4;
        this.ctx.font = fontsize1 + "px MuseoSans_900-webfont";
        this.ctx.textAlign = "center";
        this.ctx.fillText(parseFloat(speedo.value).toFixed(speedo.decimal), speedo.x, speedo.y);

        // Unit
        let fontsize2 = speedo.r / 10;
        this.ctx.font = fontsize2 + "px MuseoSans_900-webfont";
        this.ctx.fillText(speedo.unit, speedo.x, speedo.y + fontsize1/2);
      }else{
        // Value + Unit
        let fontsize1 = speedo.r / 10;
        this.ctx.font = fontsize1 + "px MuseoSans_900-webfont";
        this.ctx.textAlign = "center";
        this.ctx.fillText(speedo.icon + parseFloat(speedo.value).toFixed(speedo.decimal) + speedo.unit, speedo.x, speedo.y + speedo.r/1.8);
      }
    }
   
    // Value Arc
    if (Array.isArray(speedo.color)){
      for(let i=0; i<speedo.color.length;i++){
        let from  = speedo.color[i].from;
        let to    = speedo.color[i].to;
        let color = speedo.color[i].name;
        if ((speedo.value >= 0 && to>0 && speedo.value > to)||
            (speedo.value < 0 && from<0 && speedo.value < from)){
          this.drawArc(speedo,from,to,color);
        }else{
          if (this.inRange(speedo.value,from,to)){
            if (speedo.value >= 0 && to>0){
              this.drawArc(speedo,from,speedo.value,color);
            }else{
              this.drawArc(speedo,to,speedo.value,color);
            }         
            this.drawNeedle(speedo,color);
          }
        }
      }
    }else{
      this.drawArc(speedo,0,speedo.value,speedo.color);
      this.drawNeedle(speedo,speedo.color);
    }

    this.ctx.strokeStyle = "#000";
    this.ctx.shadowColor = "#000";
  }

  clamp(val, min, max) {
    return val > max ? max : val < min ? min : val;
  }

  map(x, in_min, in_max, out_min, out_max) {
    return this.clamp((x - in_min) * (out_max - out_min) / (in_max - in_min) + out_min, out_min,out_max);
  }

  inRange(x, min, max) {
    return ((x-min)*(x-max) <= 0);
  }
  
}