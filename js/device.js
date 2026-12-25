import {
  SERVICE_UUID,
  CHAR_STATE_UUID,
  CHAR_COMMAND_UUID,
  CHAR_SERIAL_UUID,
} from './commands.js';

const STATE_RETRY_MS = 150;
const STATE_RETRY_COUNT = 10;
const STATE_POLL_MS = 500;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

// Обертка над одной мишенью: подключение, серийный номер, снимок состояния,
// notify, опрос READ, отправка команд, счётчик попаданий.
export class TargetDevice extends EventTarget {
  constructor(bluetoothDevice) {
    super();
    this.device = bluetoothDevice;
    this.status = 'idle'; // idle | connecting | connected | disconnected
    this.serial = null;
    this.state = null;
    this.hits = 0;
    this.calibrating = false;
    this._cmdChar = null;
    this._stateChar = null;
    this._onState = this._onState.bind(this);
    this._onDisconnected = this._onDisconnected.bind(this);
    this._listeningDisconnect = false;
    this._gattChain = Promise.resolve();
    this._pollTimer = null;
    this._pollBusy = false;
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

  // Web Bluetooth не любит параллельные GATT-операции: чтение, запись и notify
  // идут строго по очереди, иначе состояние «иногда не приходит».
  _withGatt(fn) {
    const run = this._gattChain.then(fn, fn);
    this._gattChain = run.then(() => undefined, () => undefined);
    return run;
  }

  _teardownLink() {
    this._stopPolling();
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

  _startPolling() {
    this._stopPolling();
    this._pollTimer = setInterval(() => {
      if (this._pollBusy || !this.connected) return;
      this.refreshState().catch(() => {});
    }, STATE_POLL_MS);
  }

  _stopPolling() {
    if (this._pollTimer) {
      clearInterval(this._pollTimer);
      this._pollTimer = null;
    }
    this._pollBusy = false;
  }

  async connect() {
    if (this.connected) return;
    this._teardownLink();
    this.state = null;
    this._setStatus('connecting');
    try {
      const server = await this.device.gatt.connect();
      const svc = await server.getPrimaryService(SERVICE_UUID);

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

      // Сначала читаем снимок: notify у прошивки приходит только при изменении
      // и после первого пакета может больше не повториться.
      await this.refreshState();

      this._stateChar.addEventListener('characteristicvaluechanged', this._onState);
      await this._withGatt(() => this._stateChar.startNotifications());

      this.device.addEventListener('gattdisconnected', this._onDisconnected);
      this._listeningDisconnect = true;
      this._setStatus('connected');

      await this._waitForState();
      this._startPolling();
    } catch (err) {
      this._teardownLink();
      this._setStatus('disconnected');
      throw err;
    }
  }

  async _waitForState() {
    for (let i = 0; i < STATE_RETRY_COUNT && !this.state; i += 1) {
      await this.refreshState();
      if (!this.state) await sleep(STATE_RETRY_MS);
    }
  }

  async refreshState() {
    if (!this._stateChar) return this.state;
    this._pollBusy = true;
    try {
      const snapshot = await this._withGatt(() => this._stateChar.readValue());
      this._applyState(snapshot);
    } catch {
      // Пока характеристика пустая или GATT занят, ждём следующий цикл.
    } finally {
      this._pollBusy = false;
    }
    return this.state;
  }

  async send(bytes) {
    if (!this.connected || !this._cmdChar) throw new Error('устройство не подключено');
    await this._withGatt(async () => {
      if (this._cmdChar.properties.writeWithoutResponse) {
        await this._cmdChar.writeValueWithoutResponse(bytes);
      } else {
        await this._cmdChar.writeValue(bytes);
      }
    });
    await sleep(40);
    await this.refreshState();
  }

  disconnect() {
    this._stopPolling();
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
