class Serial {
  constructor(size) {
    this.API = 'serial';
    this.connected = false;
    this.protocol = "ascii";
    this.lastStatsUpdate = Date.now();
    this.statsUpdateFrequency = 500;

    // Receive buffer: bytes not decoded yet are kept at the start of the buffer
    this.buffer = new Uint8Array(size);
    this.bufferLength = 0;
    this.bytesReceived = 0;
    this.bytesRead = 0;
    this.maxLineLength = size;
    
    // Web bluetooth
    this.bluetoothName = 'BT05';
    this.bluetoothService = 0xffe0;
    this.bluetoothCharacteristic = 0xffe1;
    this.bleSending = false;
    
    // Transmition Statistics
    this.error = 0;
    this.skip = 0;
    this.success = 0;
    
    // UART binary
    this.serial_start_frame = 0xABCD;
    
    // Length of outgoing UART binary messages
    this.serial_length = 8;

    // UART incoming binary messages: field names and types, all fields are 16-bit little-endian
    this.feedback = {
      binary:    [["frame","uint16"],["cmd1","int16"],["cmd2","int16"],["speedR","int16"],["speedL","int16"],
                  ["batV","int16"],["temp","int16"],["cmdLed","uint16"],["checksum","uint16"]],
      binarycur: [["frame","uint16"],["cmd1","int16"],["cmd2","int16"],["speedR","int16"],["speedL","int16"],
                  ["batV","int16"],["temp","int16"],["dccurr","int16"],["cmdLed","uint16"],["checksum","uint16"]],
    };

    // UART outgoing binary messages
    this.usartCommand = new Struct(
      { frame:["uint16",this.serial_start_frame],
        steer:"int16",
        speed:"int16",
        checksum:"uint16",
      },0,true);

    // UART sideboard outgoing binary messages
    this.sideboardCommand = new Struct(
      { frame:["uint16",this.serial_start_frame],
        pitch:["int16",0],
        dpitch:["int16",0],
        steer:"int16",
        speed:"int16",
        switches:"uint16",
        checksum:"uint16",
      },0,true);

    // IBUS
    this.ibus_channels = 14;
    this.ibus_length = this.ibus_channels*2+4;
    this.ibus_command = 0x40; // command 0x40: channel values
  }

  setConnected(){
    connect_btn.innerHTML = '<ion-icon name="flash-off"></ion-icon>';
    API.disabled = baudrate.disabled = this.connected = true;
    send_btn.disabled = !this.connected;  
  }

  setDisconnected(){
    connect_btn.innerHTML = '<ion-icon name="flash"></ion-icon>';
    API.disabled = this.connected = false;
    baudrate.disabled = (this.API == "bluetooth");
    send_btn.disabled = !this.connected;
  } 

  async connect() {
    if (this.connected){
      // disconnect: first stop the motors, while the connection is still open
      await this.sendNeutral();
      if (this.API == 'bluetooth'){
        this.device.gatt.disconnect();
      }else{
        this.reader.cancel();
      }

      // Update UI
      this.setDisconnected();
      return;
    }
    
    if ( this.API == 'serial'){
      this.connectSerial();
    }else{
      this.connectBluetooth();
    } 
  }

  async connectSerial(){
    if (!("serial" in navigator)) return;

    try{
      this.port = await navigator.serial.requestPort();
      // Open and begin reading.
      await this.port.open({
        baudRate: baudrate.value
      });
    }catch (error){
      // No port selected, port already used by another program, ...
      log.write("Serial port not opened: " + error.message, 2);
      return;
    }

    // One writer for the whole connection
    this.writer = this.port.writable.getWriter();

    // Update UI
    this.setConnected();

    while (this.port.readable) {
      this.reader = this.port.readable.getReader();

      try{
        while (true){
          const { value, done } = await this.reader.read();
          if (done) {
            log.write("Reader canceled",2);
            break;
          }

          this.receive(value);
          if (!this.connected) break;
        }
      }catch (error) {
        // Non-fatal errors (framing, buffer overrun) keep the port readable,
        // fatal ones (cable unplugged) make it null and end the loop
        log.write("Serial read error: " + error.message, 2);
      }
      this.reader.releaseLock();
      if (!this.connected) break;
    }

    this.writer.releaseLock();
    try{
      await this.port.close();
    }catch (error){
      console.log(error);
    }
    this.setDisconnected();
  }

  connectBluetooth(){
    let options = {
          acceptAllDevices:true,
          optionalServices:[this.bluetoothService],
          //filters: [{ name: [this.bluetoothName] },{services: [this.bluetoothService]}],
          };
    navigator.bluetooth.requestDevice(options)
    .then(device => {
      //console.log(device);
      this.device = device;
      device.addEventListener('gattserverdisconnected', this.onDisconnected);
      return device.gatt.connect();
    }).
    then((server) => {
      //console.log(server);
      this.server = server;
      return server.getPrimaryService(this.bluetoothService);
    })
    .then((service) => {
      //console.log(service);
      this.service = service;
      return service.getCharacteristic(this.bluetoothCharacteristic);
    })
    .then(characteristic => characteristic.startNotifications())
    .then((characteristic) => {
      //console.log(characteristic);
      this.characteristic = characteristic;
      // Update UI
      this.setConnected();
      this.characteristic.addEventListener('characteristicvaluechanged',this.handleCharacteristicValueChanged);
    })
    .catch(error => {
      log.write("Bluetooth not connected: " + error.message, 2);
    });
  }

  handleCharacteristicValueChanged(event) {
    let value = event.target.value; // DataView, can be a part of a bigger buffer
    let chunk = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    serial.receive(chunk);
  }

  onDisconnected(event) {
    // Update UI
    serial.setDisconnected();
  }

  receive(chunk){
    // Add the new chunk at the end of the bytes not decoded yet
    if (this.bufferLength + chunk.length > this.buffer.length){
      let bigger = new Uint8Array(2 * (this.bufferLength + chunk.length));
      bigger.set(this.buffer.subarray(0, this.bufferLength));
      this.buffer = bigger;
    }
    this.buffer.set(chunk, this.bufferLength);
    this.bufferLength += chunk.length;
    this.bytesReceived += chunk.length;

    // Decode as many messages as possible, then drop the decoded bytes
    let decoded = this.protocol.startsWith("binary") ? this.readBinary() : this.readAscii();
    this.buffer.copyWithin(0, decoded, this.bufferLength);
    this.bufferLength -= decoded;
    this.bytesRead += decoded;

    // Ascii line too long (no \n, wrong mode?): drop it and wait for the next \n
    if (this.bufferLength > this.maxLineLength){
      this.skip += this.bufferLength;
      this.bytesRead += this.bufferLength;
      this.bufferLength = 0;
    }

    this.displayStats();
  }

  displayStats(){
    if ( ( Date.now() - this.lastStatsUpdate < this.statsUpdateFrequency) || statsdiv.style.display == 'none' ) return;
      this.lastStatsUpdate = Date.now();

    read.value = this.bytesRead;
    write.value = this.bytesReceived;
    success.value = this.success;
    skip.value = this.skip;
    error.value = this.error;
  }

  readBinary(){
    // Returns the number of bytes decoded
    let fields = this.feedback[this.protocol];
    let frameLength = fields.length * 2;
    let i = 0;
    while (this.bufferLength - i >= frameLength){
      // Start frame 0xABCD is sent little-endian: 0xCD then 0xAB
      if (this.buffer[i] != 0xCD || this.buffer[i+1] != 0xAB){
        i++; // incorrect start frame, try from the next byte
        this.skip++;
        continue;
      }

      // Read the fields directly from the buffer, without copying
      let dv = new DataView(this.buffer.buffer, i, frameLength);
      let message = {};
      let calcChecksum = 0;
      for (let f = 0; f < fields.length; f++){
        let [name, type] = fields[f];
        message[name] = (type == "int16") ? dv.getInt16(2*f, true) : dv.getUint16(2*f, true);
        // Checksum is XOR of all 16-bit fields except the checksum itself
        if (name != "checksum") calcChecksum ^= dv.getUint16(2*f, true);
      }

      // validate checksum
      if ( message.checksum == calcChecksum ){
        this.update(message);
      }else{
        this.error++;
        log.write(Object.keys( message ).map( key => (key + ":" + message[key])).join(" "),2);
      }

      i += frameLength; // next message
    }
    return i;
  }

  readAscii(){
    // Returns the number of bytes decoded.
    // Lines end with \n. The \n before a line is kept at the start of the buffer,
    // so the buffer always starts with \n once the first line end was found.
    let i = 0;

    // Not synchronised yet: drop the bytes before the first \n
    if (this.buffer[0] != 0x0A){
      let end = this.buffer.subarray(0, this.bufferLength).indexOf(0x0A);
      i = (end < 0) ? this.bufferLength : end;
      this.skip += i;
    }

    while (i < this.bufferLength){
      let end = this.buffer.subarray(0, this.bufferLength).indexOf(0x0A, i + 1);
      if (end < 0) break; // \n not found, wait for more data
      this.parseAscii(String.fromCharCode.apply(null, this.buffer.subarray(i + 1, end)));
      i = end;
    }
    return i;
  }

  parseAscii(string){
    let words = string.split(" ");
    let message = {};

    // It's an error, show in red
    if (string[0] == "!"){
      log.write(string,2);
      return;
    }

    // If first word doesn't contain semi-colon, no need to parse it
    if (/^.*[:]-?\d+$/.test(words[0]) == false){
      log.write(string,3);
      return;
    }

    for(let j = 0; j < words.length; j++) {
      let [index,value] = words[j].split(':');

      // Skip words without a value
      if (value === undefined) continue;
      message[index] = value;
    }

    if (Object.entries(message).length > 0) {
      this.update(message);
    }else{
      this.error++;
      log.write(string,2);
    }
  }

  update(message){
    this.success++;
    graph.updateData(message);
    telemetry.update(message);
    if (watchIn.checked) log.writeLog(message);
  }

  sendBinary() {
    let bytes = 0;
    switch (control.protocol){
      case "usart":
        bytes = new Uint8Array(
            this.usartCommand.write(
              { 
                steer:control.channel[0],
                speed:control.channel[1],
                checksum:this.serial_start_frame ^ control.channel[0] ^ control.channel[1],
              }));
        break;
      case "hovercar":
        bytes = new Uint8Array(
            this.sideboardCommand.write(
            { 
              steer:control.channel[0],
              speed:control.channel[1],
              switches:control.switches,
              checksum:this.serial_start_frame ^ control.channel[0] ^ control.channel[1] ^ control.switches,
            }));
        break;
      case "ibus":
        var ab = new ArrayBuffer(this.ibus_length);
        var dv = new DataView(ab);
        
        // Write Ibus Start Frame
        dv.setUint8(0,this.ibus_length);
        dv.setUint8(1,this.ibus_command);
        // Write channel values
        for (let i=0; i< this.ibus_channels * 2;i+=2){
          dv.setUint16(i+2, control.channel[i/2],true);
        }

        // Calculate checksum
        let checksum = 0xFFFF;
        for (let i=0; i<this.ibus_length-2;i++){
          checksum -= dv.getUint8(i);
        }
        dv.setUint16(this.ibus_length-2,checksum,true);
        
        bytes = new Uint8Array(ab);
        break;
    }

    return this.send(bytes);

  };

  async sendNeutral(){
    // Send the command of released joysticks once, e.g. before disconnecting
    // or changing protocol, so the motors stop instead of waiting for the board timeout
    if (!this.connected || control.protocol == "off") return;
    control.initJoysticks();
    control.mixer();
    // Bluetooth: wait for the message being sent, otherwise this one would be dropped
    for (let i = 0; i < 10 && this.bleSending; i++){
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    await this.sendBinary();
  }

  async send(bytes){
    if (this.API == 'serial'){
      // Web Serial
      try{
        await this.writer.write(bytes);
      }catch (error){
        // Port closed or cable unplugged: the read loop handles the disconnection
        console.log(error);
      }
    }else{
      if (this.bleSending) return;
      // Web Bluetooth
      let chunksize = 20;
      let sent = 0;
      // Keep bleSending set until the whole message is sent, so another message
      // cannot be sent between two chunks, and reset it even if a write fails
      this.bleSending = true;
      try{
        while(sent < bytes.length){
          // Sent chunks of 20 bytes because of BLE limitation
          await this.characteristic.writeValueWithoutResponse(bytes.slice(sent,sent+chunksize));
          sent += chunksize;
        }
      }catch (error){
        console.log(error);
      }finally{
        this.bleSending = false;
      }
    } 
  }
}