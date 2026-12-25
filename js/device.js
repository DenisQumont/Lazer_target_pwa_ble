import {
  SERVICE_UUID,
  CHAR_STATE_UUID,
  CHAR_COMMAND_UUID,
  CHAR_SERIAL_UUID,
} from './commands.js';

export function parseStatePacket(data) {
  if (!data || data.byteLength < 19) return null;
  return {
    hit_active: data.getUint8(0),
    mode: data.getUint8(1),
    light_Mode: data.getUint8(2),
    push_Time: data.getUint16(3, true),
    fire_Time: data.getUint16(5, true),
    threshold: data.getUint16(7, true),
    background: data.getUint16(9, true),
    sigma: data.getUint16(11, true),
    r1: data.getUint8(13), g1: data.getUint8(14), b1: data.getUint8(15),
    r2: data.getUint8(16), g2: data.getUint8(17), b2: data.getUint8(18),
  };
}

// Обертка над одной мишенью: подключение, серийный номер, подписка на notify,
// снимок состояния, отправка команд, счётчик попаданий (по фронту hit_active 0→1).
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
    this._listeningDisconnect = false;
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

  _teardownLink() {
    if (this._stateChar) {
      this._stateChar.removeEventListener('characteristicvaluechanged', this._onState);
    }
    if (this._listeningDisconnect) {
      this.device.removeEventListener('gattdisconnected', this._onDisconnected);
      this._listeningDisconnect = false;
    }
    this._cmdChar = null;
    this._stateChar = null;
  }

  async connect() {
    if (this.connected) return;
    this._teardownLink();
    this.state = null;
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
      this._stateChar.addEventListener('characteristicvaluechanged', this._onState);
      await this._stateChar.startNotifications();

      this.device.addEventListener('gattdisconnected', this._onDisconnected);
      this._listeningDisconnect = true;
      this._setStatus('connected');

      // Notify приходит только при изменении. После подключения читаем снимок,
      // иначе карточка остаётся без режима, пока плата ничего не поменяет.
      try {
        const snapshot = await this._stateChar.readValue();
        this._applyState(snapshot);
      } catch {
        // Если чтение не удалось, ждём первый notify.
      }
    } catch (err) {
      this._teardownLink();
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
    else {
      this._teardownLink();
      this._setStatus('disconnected');
    }
  }

  _applyState(data) {
    const parsed = parseStatePacket(data);
    if (!parsed) return;
    const first = this.state === null;
    const prevHit = first ? parsed.hit_active : this.state.hit_active;
    this.state = parsed;
    // HIT_SHOW_TIME = 2000 мс, поэтому считаем попадания по фронту 0→1.
    // Первый снимок только запоминаем: иначе попадание, уже идущее на плате,
    // ошибочно увеличит счётчик при подключении.
    if (!first && prevHit === 0 && this.state.hit_active === 1) this.hits += 1;
    this.dispatchEvent(new Event('state'));
  }

  _onState(event) {
    this._applyState(event.target.value);
  }

  _onDisconnected() {
    this._teardownLink();
    this._setStatus('disconnected');
  }
}
