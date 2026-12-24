import {
  SERVICE_UUID,
  CHAR_STATE_UUID,
  CHAR_COMMAND_UUID,
  CHAR_SERIAL_UUID,
} from './commands.js';

// Обертка над одной мишенью: подключение, серийный номер, подписка на notify,
// отправка команд, счётчик попаданий (по фронту hit_active 0→1).
export class TargetDevice extends EventTarget {
  constructor(bluetoothDevice) {
    super();
    this.device = bluetoothDevice;
    this.status = 'idle'; // idle | connecting | connected | disconnected
    this.serial = null;
    this.state = null; // последний распарсенный пакет состояния (19 байт)
    this.hits = 0;
    this.calibrating = false;
    this._cmdChar = null;
    this._stateChar = null;
    this._onState = this._onState.bind(this);
    this._onDisconnected = this._onDisconnected.bind(this);
  }

  get id() {
    return this.device.id;
  }

  get connected() {
    return this.status === 'connected';
  }

  get label() {
    return this.serial ? `S/N ${this.serial}` : (this.device.name || 'TARGET');
  }

  _setStatus(status) {
    this.status = status;
    this.dispatchEvent(new Event('status'));
  }

  async connect() {
    if (this.connected) return;
    this._setStatus('connecting');
    try {
      const server = await this.device.gatt.connect();
      const svc = await server.getPrimaryService(SERVICE_UUID);

      // Серийный номер из кастомной характеристики (SERIAL_NUMBER_PWA_UUID).
      // Не критично: если прочитать не удалось, работаем без него.
      try {
        const serialChar = await svc.getCharacteristic(CHAR_SERIAL_UUID);
        const value = await serialChar.readValue();
        const text = new TextDecoder().decode(value).replace(/\0+$/, '').trim();
        this.serial = text || null;
      } catch {
        this.serial = null;
      }

      this._cmdChar = await svc.getCharacteristic(CHAR_COMMAND_UUID);

      this._stateChar = await svc.getCharacteristic(CHAR_STATE_UUID);
      await this._stateChar.startNotifications();
      this._stateChar.addEventListener('characteristicvaluechanged', this._onState);

      this.device.addEventListener('gattdisconnected', this._onDisconnected);
      this._setStatus('connected');
    } catch (err) {
      this._setStatus('disconnected');
      throw err;
    }
  }

  async send(bytes) {
    if (!this.connected || !this._cmdChar) throw new Error('устройство не подключено');
    if (this._cmdChar.properties.writeWithoutResponse) {
      await this._cmdChar.writeValueWithoutResponse(bytes);
    } else {
      await this._cmdChar.writeValue(bytes);
    }
  }

  disconnect() {
    if (this.device.gatt.connected) this.device.gatt.disconnect();
    else this._setStatus('disconnected');
  }

  _onState(event) {
    const d = event.target.value;
    if (d.byteLength < 19) return;
    const prevHit = this.state ? this.state.hit_active : 0;
    this.state = {
      hit_active: d.getUint8(0),
      mode: d.getUint8(1),
      light_Mode: d.getUint8(2),
      push_Time: d.getUint16(3, true),
      fire_Time: d.getUint16(5, true),
      threshold: d.getUint16(7, true),
      background: d.getUint16(9, true),
      sigma: d.getUint16(11, true),
      r1: d.getUint8(13), g1: d.getUint8(14), b1: d.getUint8(15),
      r2: d.getUint8(16), g2: d.getUint8(17), b2: d.getUint8(18),
    };
    // HIT_SHOW_TIME = 2000 мс, поэтому считаем попадания по фронту 0→1.
    if (prevHit === 0 && this.state.hit_active === 1) this.hits += 1;
    this.dispatchEvent(new Event('state'));
  }

  _onDisconnected() {
    this._setStatus('disconnected');
  }
}
