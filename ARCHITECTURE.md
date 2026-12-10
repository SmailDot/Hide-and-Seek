# Hide-and-Seek（獵逃行動）完整計畫與系統架構書 v1.1

- **專案倉庫**：`https://github.com/SmailDot/Hide-and-Seek.git`
- **專案定位**：零硬體成本的實體城市躲貓貓（Real-Life LBS Tag）團康遊戲系統。玩家僅需使用手機即可開團、劃定電子圍欄、定位共享、雷達追捕與感染轉換。
- **核心設計哲學**：**「胖後端、瘦前端（Server-Authoritative）」**。所有遊戲規則、計時器、視野過濾、越界處罰、抓捕驗證與防作弊判定皆由後端統一計算；Android 與 Web/iOS 前端僅負責上報感測資料、渲染後端狀態與執行本地視聽震動回饋。

> **v1.1 變更摘要**：修正 PIN 刷新週期矛盾（統一 120 秒）、新增 `PAUSED` 階段與 `PAUSE`/`RESUME`、`DISCONNECTED` 改為獨立欄位 `isConnected`、釐清被抓狀態與 PIN/QR 使用條件、新增 `room:restart`、`radarFirstPulseImmediate`、參數範圍、`GameEndReason` enum、視野過濾細則、限流規則與已知限制（§8）。

---

## 1. AI 協作分工與目錄所有權（STRICT BOUNDARIES）

本專案採 Monorepo 管理，嚴格劃分各代理人的負責範圍，避免雙端規則飄移或覆蓋彼此程式碼。

```text
Hide-and-Seek/
├── ARCHITECTURE.md          # [唯一真相來源] 規則與通訊協議，任何變更必先更新此檔
├── docs/                    # 補充文件（部署腳本、Google Play 封測清單）
├── server/                  # [Claude 負責] Node.js + TypeScript + Socket.IO 後端
│   ├── src/
│   │   ├── index.ts         # Express + Socket.IO 入口與健康檢查 API
│   │   ├── engine/          # 房間管理、狀態機、圍欄判定、雷達排程
│   │   ├── security/        # 防作弊引擎（速度校驗、精度過濾、動態碼簽發、限流）
│   │   └── types/
│   │       └── protocol.ts  # [型別唯一來源] 與本檔完全對齊；web/types 直接複製此檔
│   ├── Dockerfile
│   └── package.json
├── android/                 # [Claude 負責] 原生 Android App (Kotlin + Jetpack Compose)
│   └── app/src/main/java/me/aidot/hideandseek/
│       ├── network/         # Socket.IO Client + 斷線重連
│       ├── location/        # Foreground Service + FusedLocation + isMock 偵測
│       ├── ui/              # Jetpack Compose 畫面（大廳、地圖、抓捕、裁判、結算）
│       ├── scanner/         # CameraX + ML Kit QR 掃描 + QR 生成
│       └── ads/             # Google AdMob (僅大廳 Banner 與結算頁插頁廣告)
└── web/                     # [Google AI Studio 負責] iOS / Web PWA (React + Vite)
    ├── src/
    │   ├── services/        # GameService 介面（支援 SocketIO 模式與本地模擬器模式）
    │   ├── components/      # 地圖、雷達 HUD、動態 QR、掃碼器、裁判面板、口袋防誤觸模式
    │   ├── utils/           # Web Audio 音效合成、Haversine 輔助、Wake Lock
    │   └── types/           # 複製自 server/src/types/protocol.ts，不得手改
    ├── public/manifest.json # PWA 設定（支援 iOS 加入主畫面）
    └── package.json
```

### 協作鐵律
1. **協議不可私自變更**：任何端點都不得自行新增或更名 Socket 事件與 JSON 欄位。若需調整規則，必須先更新 `ARCHITECTURE.md` 並 Commit。
2. **目錄隔離**：Claude 僅修改 `/server` 與 `/android`；Google AI Studio 僅修改 `/web`（若 Google AI Studio 獨立匯出，直接覆蓋 `/web` 內容即可）。
3. **型別唯一來源**：`server/src/types/protocol.ts` 為協議型別唯一來源，`/web/src/types` 直接複製。Server 端附契約測試，確保事件名稱與本檔 §4 一致。
4. **視覺與地圖一致性**：Android 與 Web 皆採用免費的 **CartoDB Dark Matter（OpenStreetMap）暗黑戰術圖磚**，不依賴需綁卡計費的 Google Maps SDK。

---

## 2. 基礎設施與網域部署規劃

針對輕量級 VPS（1 vCPU / 1GB RAM 等級）搭配 Cloudflare 進行極致輕量化設計：

| 網域 | 對應模組 | 部署方式 | 關鍵設定 |
| :--- | :--- | :--- | :--- |
| `aidot.me` | 官網與 APK 下載頁 | Cloudflare Pages / 靜態託管 | 放遊戲介紹、Android APK 直接下載連結、Google Play 連結與 `play.aidot.me` 入口 |
| `play.aidot.me` | `/web` (iOS / Web PWA) | Cloudflare Pages / Nginx 靜態檔 | **強制 HTTPS**（iOS Safari 呼叫 GPS 與相機的必要條件）；支援深層連結 `play.aidot.me/join/:roomCode` |
| `api.aidot.me` | `/server` (Node.js) | 輕量 VPS + Nginx + PM2 / Docker | 開啟 Cloudflare Proxy（免費 SSL + WSS）；遊戲房間狀態**全存記憶體 (In-Memory Map)**，不頻繁讀寫硬碟 |

### Cloudflare WebSocket 防斷線規範
- Cloudflare 免費版會切斷閒置超過 100 秒的連線。
- 後端 Socket.IO **必須設定** `pingInterval: 25000`、`pingTimeout: 20000`，並於 Nginx 反代加入 `proxy_read_timeout 3600s` 與 `Upgrade / Connection` 標頭。

### CORS
- Socket.IO `cors.origin` 僅允許 `https://play.aidot.me` 與開發用 `http://localhost:*`。Android 原生連線不受 CORS 限制。

---

## 3. 核心遊戲規則與狀態機（Server 權威執行）

### 3.1 角色定義（`PlayerRole`）
| 角色 | 視野權限 | 核心互動能力 |
| :--- | :--- | :--- |
| **人類 (`HUMAN`)** | 看見自己、電子圍欄；**自己仍存活時**才看見其他存活人類隊友（被抓／淘汰後失去隊友視野，防止向鬼通風報信）。**永遠看不到鬼的位置**。 | 出示每 120 秒自動刷新的動態 QR Code 與 4 位數驗證碼；雷達暴露時收到警示。 |
| **鬼 (`GHOST`)** | 看見自己、鬼隊友、圍欄；僅在**雷達脈衝期間**看見全場存活人類紅點。 | 開啟相機掃描人類 QR Code（或輸入 4 位數碼）完成抓捕，將人類轉為鬼陣營。 |
| **第三方裁判 (`REFEREE`)** | **上帝視角**：無視雷達冷卻，即時看見全員位置、移動速度、越界狀態與防作弊標記。 | 踢出玩家、手動轉陣營、發送全場廣播訊息、暫停/恢復或強制結束對局。不計入勝負人數。 |

#### 房主權限（`isHost`）
- 房主本身為**裁判**時：擁有完整裁判權限。
- 房主本身為**玩家**時：僅可使用 `KICK`、`BROADCAST`、`PAUSE`、`RESUME`、`END_GAME`；**不可** `FORCE_GHOST` / `FORCE_HUMAN`，**無上帝視角**（避免球員兼裁判）。
- 房主專屬：`room:update_config`、`room:start`、`room:restart`。

#### 視野過濾細則（`room:state` 單播前由 Server 套用）
| 欄位 | 全場可見 | 僅同陣營 + 裁判可見（其他人收到 `null` / `false`） |
| :--- | :--- | :--- |
| `playerId`、`nickname`、`platform`、`role`、`status`、`isConnected`、`isHost`、`captureCount` | ✅ | |
| `location` | | ✅（例外：雷達期間鬼可見所有存活人類） |
| `isOutOfBounds`、`oobDeadlineMs` | | ✅（避免間接洩漏位置） |
| `antiCheatFlag` | | 僅裁判 + 房主 + 本人 |

### 3.2 對局五階段流程（`GamePhase`）
1. **`LOBBY`（開團大廳）**
   - 房主建立房間，自動生成 6 碼大寫房號（排除易混淆字元 `O, 0, I, 1`）與分享 QR Code。
   - 建立房間時設定可全部省略（套用預設值），**圍欄可先為 `null`**；房主於大廳地圖劃定活動範圍（**圓形**：圓心 + 半徑 100m~2000m；或 **多邊形**：3~20 頂點、不可自交、面積至少 1 m²（邊緣相觸容差 0.5 m）、**寬度至少 20 m**——平均寬度（2 × 面積 ÷ 周長）≥ 20 m，且不得有橫跨內部、窄於 20 m 的瓶頸／尖刺）並以 `room:update_config` 設定。`room:start` 時才完整驗證（失敗回 `INVALID_GEOFENCE`）。
   - 房主設定躲藏時間、總時長、雷達間隔、首次雷達時機、越界懲罰、初始鬼人數（隨機抽選或房主指定）。
   - 玩家免註冊進入（綁定本地持久化 UUID），可自選加入為一般玩家或申請擔任裁判。房間上限 **30 人（含裁判）**，超過回 `ROOM_FULL`；暱稱不需唯一。
   - 同一 `deviceId` 加入新房間時，自動離開舊房間。
2. **`HIDING`（躲藏準備期，預設 180 秒，開房時可調整）**
   - 遊戲開始並完成陣營分配，人類四散躲藏。
   - 此階段鬼看不到人類座標，且抓捕功能鎖定（不可提前抓人）；越界規則已生效。
3. **`HUNTING`（正式追捕期，預設 1800 秒，開房時可調整）**
   - 抓捕功能解鎖。
   - **雷達脈衝排程**：每隔 `radarIntervalSec`（預設 180 秒）觸發一次全圖掃描，持續 `radarRevealSec`（預設 12 秒）。期間鬼端地圖顯示所有存活人類即時紅點（斷線中的人類顯示**最後回報位置**），人類端收到暴露警告。
   - **首次雷達**：`radarFirstPulseImmediate = true` → HUNTING 開始時立即掃描；`false`（預設）→ HUNTING 開始後 `radarIntervalSec` 才首次掃描。
   - **感染機制**：人類被鬼成功抓捕後，立即轉換為 `GHOST` 加入抓人行列（可於大廳切換「感染模式 / 淘汰模式」，預設感染模式）。
4. **`PAUSED`（暫停）**
   - 僅裁判或房主可於 `HIDING` / `HUNTING` 期間以 `PAUSE` 進入，`RESUME` 恢復至暫停前階段。
   - 暫停期間**所有計時凍結**（階段倒數、雷達排程、越界倒數、斷線保留倒數、PIN 輪替），恢復後各計時器以剩餘時間繼續；抓捕、越界判定暫停。
   - 暫停與恢復皆以 `game:paused` 廣播全場（例：有人受傷、下雨）。
5. **`ENDED`（結算畫面）**
   - **勝利條件**（`GameEndReason`）：
     - 所有人類皆被抓捕或淘汰 → **鬼陣營勝利**（`ALL_HUMANS_CAUGHT`）。
     - 倒數歸零時至少 1 名人類存活 → **人類陣營勝利**（`TIME_UP`）。
     - 場上已無存活鬼（斷線 180 秒保留期內仍算存活）→ **人類陣營勝利**，立即結束（`NO_GHOSTS_LEFT`）。
     - 裁判/房主 `END_GAME` → 依當下存活人數判定，人類 ≥1 即人類勝（`REFEREE_ENDED`）。
   - 輸出排行榜：存活最久人類、抓捕最多鬼王、個人移動總距離（公尺）。
   - 房主可 `room:restart` 回到 `LOBBY`：保留房號、設定與成員，所有非裁判玩家重置為 `HUMAN / ALIVE`，統計歸零。

### 3.3 玩家狀態定義（`PlayerStatus` 與 `isConnected`）
| 狀況 | `role` | `status` |
| :--- | :--- | :--- |
| 存活人類 / 鬼 | `HUMAN` / `GHOST` | `ALIVE` |
| 感染模式被抓 | 轉為 `GHOST` | `ALIVE`（照常活動、可抓人） |
| 淘汰模式被抓 | `HUMAN` | `CAPTURED` |
| 越界超時（懲罰 `ELIMINATE`）、斷線超時、遊戲中主動離開、裁判處置 | 不變 | `ELIMINATED` |
| 越界超時（懲罰 `CONVERT_TO_GHOST`） | 轉為 `GHOST` | `ALIVE` |

- 連線狀態以獨立欄位 `isConnected: boolean` 表示，與 `status` 無關。

### 3.4 電子圍欄與抗漂移機制（Geofencing）
- **雙層邊界**：地圖顯示**實線紅框（宣告安全區）**與**外擴 `bufferMeters`（預設 15 公尺）的虛線緩衝區**。
- **防誤殺邏輯**：
  - 只有當玩家定位精度合格（`accuracy <= 50m`）且座標超出**緩衝區**時，才進入越界狀態。
  - 進入越界狀態立即啟動 `oobGraceSec`（預設 15 秒）倒數，推送警報與震動。
  - **只有** `accuracy <= 50m` 且位於緩衝區內的座標可解除越界；精度不合格的座標**不會暫停或解除**倒數。
  - **人類**：倒數歸零 → 依設定執行「轉為鬼 (`CONVERT_TO_GHOST`)」或「淘汰 (`ELIMINATE`)」並全場播報。
  - **鬼**：越界只警告並通報裁判，不受懲罰；**越界期間不可抓人**（`capture:attempt` 回 `OUT_OF_BOUNDS`）。
  - 裁判不受圍欄限制。`LOBBY`、`PAUSED`、`ENDED` 不判定越界。

### 3.5 斷線重連與房主移交
- 玩家因切背景或訊號短暫中斷斷線時，Server 保留其座位與狀態 **180 秒**（`isConnected = false`），重新連線攜帶相同 `deviceId` 自動無縫恢復原陣營與畫面。
- **斷線超過 180 秒**：存活人類 → `ELIMINATED`（reason `DISCONNECTED`）；鬼 → `ELIMINATED`；`LOBBY` 中 → 直接移出房間。斷線期間雷達照常顯示其最後回報位置。
- 若房主斷線超過 60 秒或主動離開，自動將 `isHost` 移交給房內最早加入且在線的裁判，無裁判則為最早加入且在線的玩家。
- 遊戲開始後（`HIDING` / `HUNTING` / `PAUSED`）**不接受新玩家加入**（`GAME_ALREADY_STARTED`），直到本局結束；**裁判可中途加入**；原房內玩家可重連。
- 房間若超過 15 分鐘無任何在線玩家，Server 自動銷毀釋放記憶體。

---

## 4. 跨端通訊協議規範（Socket.IO v4 Protocol）

### 4.1 連線 Handshake Auth
```ts
export interface ClientAuth {
  deviceId: string;                     // 本地生成並持久化之 UUID v4
  nickname: string;                     // 1~16 字元（trim 後），不需唯一
  platform: 'android' | 'ios_web' | 'web';
  appVersion: string;                   // 例如 "1.0.0"
}
```

### 4.2 共用資料結構（TypeScript Schema）
Android Kotlin 端須使用對應的 `@Serializable` Data Class，確保 JSON Key 名稱與型別 100% 一致。

```ts
export type GamePhase = 'LOBBY' | 'HIDING' | 'HUNTING' | 'PAUSED' | 'ENDED';
export type PlayerRole = 'HUMAN' | 'GHOST' | 'REFEREE';
export type PlayerStatus = 'ALIVE' | 'CAPTURED' | 'ELIMINATED';
export type OobPenalty = 'CONVERT_TO_GHOST' | 'ELIMINATE';
export type CaptureMode = 'INFECTION' | 'ELIMINATION';
export type AntiCheatFlag = 'NONE' | 'MOCK_LOCATION' | 'SPEED_EXCEEDED';
export type GameEndReason = 'ALL_HUMANS_CAUGHT' | 'TIME_UP' | 'NO_GHOSTS_LEFT' | 'REFEREE_ENDED';
export type RefereeAction = 'KICK' | 'FORCE_GHOST' | 'FORCE_HUMAN' | 'BROADCAST' | 'PAUSE' | 'RESUME' | 'END_GAME';

export interface LatLng {
  lat: number;
  lng: number;
}

export interface GeofenceConfig {
  type: 'CIRCLE' | 'POLYGON';
  center?: LatLng;            // type === 'CIRCLE' 必填
  radiusMeters?: number;      // 100 ~ 2000
  vertices?: LatLng[];        // type === 'POLYGON' 必填，3 ~ 20 點，不可自交，最窄處 ≥ 20 m
  bufferMeters: number;       // 0 ~ 50，預設 15
}

export interface RoomConfig {
  geofence: GeofenceConfig | null; // LOBBY 可為 null，room:start 時必須有效
  hidingDurationSec: number;  // 30 ~ 900，預設 180
  gameDurationSec: number;    // 300 ~ 7200，預設 1800
  radarIntervalSec: number;   // 60 ~ 900，預設 180
  radarRevealSec: number;     // 5 ~ 60 且 < radarIntervalSec，預設 12
  radarFirstPulseImmediate: boolean; // 預設 false
  oobGraceSec: number;        // 5 ~ 60，預設 15
  oobPenalty: OobPenalty;     // 預設 'CONVERT_TO_GHOST'
  captureMode: CaptureMode;   // 預設 'INFECTION'
  initialGhostCount: number;  // 1 ≤ n < 非裁判玩家數（room:start 時驗證），預設 1
  maxSpeedKmh: number;        // 10 ~ 60，預設 35 (徒步防作弊上限)
  allowManualGhostPick: boolean; // 預設 false
  selectedGhostIds?: string[];   // playerId 陣列；allowManualGhostPick 時長度須等於 initialGhostCount
}

export interface PlayerLocation {
  lat: number;
  lng: number;
  accuracy: number;           // 公尺
  speedKmh: number;           // Server 估算時速
  updatedAtMs: number;        // Unix ms
}

export interface PlayerPublicState {
  playerId: string;           // = deviceId（v1 已知限制，見 §8）
  nickname: string;
  platform: 'android' | 'ios_web' | 'web';
  role: PlayerRole;
  status: PlayerStatus;
  isConnected: boolean;
  isHost: boolean;
  isOutOfBounds: boolean;     // 無權限檢視時為 false
  oobDeadlineMs: number | null; // 無權限檢視時為 null
  antiCheatFlag: AntiCheatFlag; // 無權限檢視時為 'NONE'
  captureCount: number;
  // Server 依接收者身分過濾，無權限檢視時為 null
  location: PlayerLocation | null;
}

export interface RoomStatePayload {
  roomCode: string;
  phase: GamePhase;
  pausedPhase: 'HIDING' | 'HUNTING' | null; // phase === 'PAUSED' 時為暫停前階段
  config: RoomConfig;
  serverTimeMs: number;             // Client 用於計算 clockOffset = serverTimeMs - Date.now()
  phaseEndsAtMs: number | null;     // PAUSED 時為 null
  phaseRemainingMs: number | null;  // PAUSED 時提供剩餘毫秒，其餘為 null
  nextRadarAtMs: number | null;
  radarActiveUntilMs: number | null;
  selfPlayerId: string;
  players: PlayerPublicState[];
}

export interface AckResponse<T = undefined> {
  ok: boolean;
  data?: T;
  errorCode?: ErrorCode;
  message?: string;
}

export type ErrorCode =
  | 'ROOM_NOT_FOUND'
  | 'ROOM_FULL'
  | 'GAME_ALREADY_STARTED'
  | 'NOT_ENOUGH_PLAYERS'
  | 'UNAUTHORIZED'
  | 'INVALID_CONFIG'
  | 'INVALID_GEOFENCE'
  | 'INVALID_CAPTURE_CODE'
  | 'CAPTURE_LOCKED_IN_HIDING'
  | 'DISTANCE_TOO_FAR'
  | 'QR_REQUIRED'
  | 'OUT_OF_BOUNDS'
  | 'GAME_PAUSED'
  | 'INVALID_ACTION'          // 動作在目前階段不可用、目標無效或訊息為空
  | 'MOCK_LOCATION_DETECTED'
  | 'RATE_LIMITED';
```

### 4.3 Client -> Server 事件
除 `location:update` 外，所有操作型事件均支援 Socket.IO Acknowledgement Callback (`AckResponse`)。

| 事件名稱 | Payload | 說明與權限 |
| :--- | :--- | :--- |
| `room:create` | `{ config?: Partial<RoomConfig>, joinAsReferee?: boolean }` | 建立房間，缺省欄位套預設值，Ack 回傳 `{ roomCode }` |
| `room:join` | `{ roomCode: string, rolePreference?: 'PLAYER' \| 'REFEREE' }` | 加入房間；若該 `deviceId` 已在房內則直接重連恢復 |
| `room:leave` | `{}` | 主動離開房間（遊戲中離開的人類 / 鬼 → `ELIMINATED`） |
| `room:update_config` | `{ config: Partial<RoomConfig> }` | 僅 `isHost` 於 `LOBBY` 可呼叫；欄位超出範圍回 `INVALID_CONFIG` |
| `room:start` | `{}` | 僅 `isHost` 於 `LOBBY` 可呼叫，至少需 2 名非裁判玩家；驗證圍欄與 `initialGhostCount` |
| `room:restart` | `{}` | 僅 `isHost` 於 `ENDED` 可呼叫，回到 `LOBBY` |
| `location:update` | `{ lat: number, lng: number, accuracy: number, isMock: boolean, timestampMs: number }` | 每 2~3 秒上報一次（無 Ack）；超過 2 次/秒直接丟棄 |
| `capture:attempt` | `{ code: string }` | 僅 `GHOST` 於 `HUNTING` 階段可呼叫。`code` 可為完整 QR 字串或 4 位數動態 PIN（規則見 §5.1） |
| `referee:action` | `{ action: RefereeAction, targetPlayerId?: string, message?: string }` | `REFEREE` 可呼叫全部；房主為玩家時僅 `KICK`/`BROADCAST`/`PAUSE`/`RESUME`/`END_GAME` |

### 4.4 Server -> Client 事件
| 事件名稱 | Payload | 雙端必做視聽回饋 |
| :--- | :--- | :--- |
| `room:state` | `RoomStatePayload` | 每 2 秒或關鍵狀態變更時單播（已做視野過濾）。更新地圖、計時器與狀態列 |
| `player:capture_code` | `{ qrPayload: string, pin4: string, expiresAtMs: number }` | 僅推送給存活 `HUMAN`。**每 120 秒**更新一次，畫面繪製 QR Code 與 4 位數大字碼 |
| `radar:pulse` | `{ activeUntilMs: number }` | 播放雷達掃描音效；鬼端地圖出現掃描波紋；人類端邊緣紅光閃爍 + 短震 2 下 |
| `player:oob_warning` | `{ isOutOfBounds: boolean, deadlineMs: number \| null }` | `true`：顯示全螢幕半透明紅色倒數遮罩 + 連續急震 + 警報音（鬼端 `deadlineMs` 為 null，僅警告）；`false`：立即解除 |
| `player:captured` | `{ victimId: string, victimName: string, captorId: string \| null, captorName: string \| null, reason: 'TAGGED' \| 'OOB_TIMEOUT' \| 'DISCONNECTED' \| 'LEFT' \| 'REFEREE' }` | 全場頂部播報橫幅 + 感染低音音效；若 `victimId` 為自己，畫面切換鬼陣營紅黑主題並長震 1 秒 |
| `game:paused` | `{ paused: boolean, byName: string, atMs: number }` | 全場高醒目橫幅（暫停 / 恢復）+ 提示音 |
| `referee:broadcast` | `{ senderName: string, message: string, sentAtMs: number }` | 全場彈出高醒目公告橫幅 + 提示音 |
| `anticheat:alert` | `{ suspectId: string, nickname: string, flag: AntiCheatFlag \| 'GHOST_OUT_OF_BOUNDS', detail: string }` | 推播給 `REFEREE` 與 `isHost` 高亮標記；若為 `MOCK_LOCATION` 同步通知當事人已被鎖定 |
| `game:ended` | `{ winner: 'HUMAN' \| 'GHOST', reason: GameEndReason, stats: PlayerEndStat[] }` | 跳轉戰績結算頁（Android 端於此觸發插頁廣告） |

```ts
export interface PlayerEndStat {
  playerId: string;
  nickname: string;
  finalRole: PlayerRole;
  initialRole: PlayerRole;
  finalStatus: PlayerStatus;
  captureCount: number;
  survivalSec: number;        // 以人類身分存活的秒數（初始鬼為 0）
  distanceMeters: number;
}
```

---

## 5. 抓捕驗證與多層防作弊規格（Server 實作）

### 5.1 動態抓捕碼（防截圖、防遠端報碼）
- **QR 字串格式**：`CTAG:<roomCode>:<victimPlayerId>:<pin4>`
- **滾動有效窗格**：Server **每 120 秒**為每位存活人類隨機產生房內不重複的 4 位數字 `pin4`，同時保留上一組碼 **5 秒寬限期**，避免掃碼瞬間剛好換碼導致失敗。
- **驗證步驟**：
  1. 確認請求者為 `GHOST`、`status = ALIVE`、處於 `HUNTING` 階段（`HIDING` 回 `CAPTURE_LOCKED_IN_HIDING`、`PAUSED` 回 `GAME_PAUSED`）、自身未越界（否則 `OUT_OF_BOUNDS`）、未被標記 `MOCK_LOCATION`（否則 `MOCK_LOCATION_DETECTED`）。
  2. 解析 `code`（支援完整 `CTAG:...` 字串或純 4 位數 `pin4`），比對房內對應存活 `HUMAN`；不符回 `INVALID_CAPTURE_CODE`。
  3. **實體距離校驗**（Haversine）：
     | 條件 | PIN | QR |
     | :--- | :--- | :--- |
     | 雙方皆有 30 秒內、`accuracy <= 50` 的座標，且距離 **≤ 60m** | ✅ | ✅ |
     | 任一方座標不足（過舊或精度不合格），無法確認距離 | ❌ `QR_REQUIRED` | ✅ |
     | 距離 **> 60m** | ❌ `DISTANCE_TOO_FAR` | ❌ `DISTANCE_TOO_FAR` |
- **限流**：每隻鬼 30 秒內失敗 5 次 → 鎖定 30 秒，期間一律回 `RATE_LIMITED`。

### 5.2 防作弊引擎（Anti-Cheat）
1. **精度過濾（抗飄移）**：若上報的 `accuracy > 50` 公尺，地圖以虛線大圓標記大概位置，但**跳過越界判定與超速判定**。
2. **Android 虛擬定位阻擋**：若 `isMock === true`，Server 立即標記 `MOCK_LOCATION`，拒收該玩家後續定位並通報裁判與房主；**不自動處罰**，由裁判 / 房主決定 `KICK` 或其他處置。被標記者不可抓人。
3. **瞬移與交通工具偵測**：僅使用 `accuracy <= 30` 且時間差 `>= 1.5s` 的相鄰座標計算時速 `v = Δd / Δt`。若**連續 2 次**超過 `config.maxSpeedKmh`（預設 35 km/h），標記 `SPEED_EXCEEDED` 並推送 `anticheat:alert` 至裁判面板。

---

## 6. 雙平台硬體適配與 UI 設計規範

### 6.1 Android 原生 App 規格（Claude 負責：`/android`）
- **架構**：Kotlin + Jetpack Compose + MVVM + Hilt（或輕量單例 Service）+ Socket.IO Java Client。
- **地圖**：**MapLibre Android SDK**（或 `osmdroid`），載入 CartoDB Dark Matter 圖磚，繪製安全區多邊形/圓形、外擴虛線緩衝圈、玩家標記與雷達擴散動畫。
- **前景定位服務（關鍵）**：
  - 實作 `LocationTrackingService`（宣告 `FOREGROUND_SERVICE_LOCATION`，符合 Android 14/15 規範）。
  - 使用 `FusedLocationProviderClient`（`PRIORITY_HIGH_ACCURACY`, interval 2500ms）。
  - 遊戲開始前引導使用者授予「精確位置」、「通知權限（Android 13+）」與「忽略電池最佳化」，確保鎖屏放口袋不斷線。
  - ⚠️ Google Play 對 `FOREGROUND_SERVICE_LOCATION` 與 `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` 審核嚴格，需於 Phase 3 前備妥權限宣告與示範影片。
- **防作弊讀取**：使用 `location.isMock`（API 31+）與 `location.isFromMockProvider`（API 31 以下）真實回傳 `isMock`。
- **震動反饋**：使用 `VibratorManager` / `VibrationEffect` 實作三種觸覺波形：
  - 雷達掃描：短震兩次 `[0, 120, 100, 120]`
  - 越界警報：急促循環 `[0, 300, 200, 300]`
  - 被抓感染：沉重長震 `[0, 800]`
- **掃碼與生成**：CameraX + Google ML Kit Barcode Scanning（掃描）+ ZXing（生成動態 QR）。
- **AdMob 變現配置**：
  - **大廳頁面底部**：固定高度 Adaptive Banner 廣告。
  - **遊戲進行中（`HIDING` / `HUNTING` / `PAUSED`）**：**嚴禁顯示任何廣告**。
  - **結算畫面（`ENDED`）**：進入結算時展示一次 Interstitial（插頁式）廣告（開發階段請一律使用 Google 官方測試用 Ad Unit ID）。

### 6.2 iOS / Web PWA 規格（Google AI Studio 負責：`/web`）
- **架構**：React + TypeScript + Tailwind CSS + Vite + `socket.io-client` + `leaflet` + `qrcode.react` + `html5-qrcode`。
- **iOS Safari 限制克服方案**：
  1. **鎖屏斷線解法（口袋省電防誤觸模式 Pocket Mode）**：提供一鍵切換全黑畫面模式，底層呼叫 `navigator.wakeLock.request('screen')` 防止螢幕自動休眠，畫面覆蓋極暗防誤觸層（僅微弱顯示剩餘時間與狀態，需**長按解鎖鈕 2 秒**才恢復操作）。
  2. **無震動 API 替代方案**：呼叫 `navigator.vibrate?.(...)` 時做安全檢查，並**強制同步觸發 Web Audio API 合成戰術音效 + 全螢幕邊緣紅光閃爍**。
  3. **iOS 音效解鎖**：在玩家點擊「加入房間 / 準備開始」的首次點擊事件中，主動呼叫 `audioContext.resume()` 解鎖 iOS 音訊播放權限。
- **Web 無虛擬定位偵測**：`isMock` 一律送 `false`，防作弊僅依賴速度校驗（見 §8）。
- **開發預覽雙模式（方便在 AI Studio 直接打磨測試）**：
  - 抽象出 `IGameService` 介面，預設依據環境變數 `VITE_API_URL` 連接真實伺服器 `https://api.aidot.me`。
  - 保留一個可切換的 **「單機模擬器模式（Mock Mode）」**（含 6 名自動移動 AI、身分快速切換與模擬越界/超速按鈕），讓開發者在沒有連到 VPS 時也能於瀏覽器內完整測試所有畫面與互動手感。

### 6.3 視覺設計規範（戶外強光高對比暗黑戰術風）
| 元素 | 色碼規範 | 用途 |
| :--- | :--- | :--- |
| 背景主色 | `#0B0F19` | 深藍黑戰術底色，搭配 CartoDB Dark Matter 地圖 |
| 人類陣營主色 | `#00E5FF`（電光青） | 人類 HUD、隊友標記、存活安全感 |
| 鬼陣營 / 警告色 | `#FF2A5F`（警戒紅） | 鬼 HUD、越界紅圈、雷達紅點、感染警示 |
| 裁判 / 上帝視角 | `#F5B700`（戰術琥珀金） | 裁判專屬介面、全場廣播橫幅、暫停橫幅 |
| 安全區圍欄 | 實線 `#FF2A5F` + 外擴 15m 虛線 `#FF2A5F` (Opacity 45%) | 清晰區分安全線與容錯緩衝帶 |

---

## 7. 開發里程碑（Milestones）

- **Phase 1：後端核心 + Web PWA 實測閉環**
  - Claude 完成 `/server` 全部規則引擎、防作弊、單元測試（Vitest，注入 clock 以測試計時邏輯）與 Docker 部署檔，部署至 `api.aidot.me`。
  - Google AI Studio 完成 `/web` 戰術介面與 Socket.IO 對接，部署至 `play.aidot.me`。
  - 使用兩台手機（Android + iPhone）開瀏覽器在戶外公園實測圍欄、雷達、QR 抓捕與延遲。
- **Phase 2：原生 Android App 建置**
  - Claude 依據穩定後的 `/server` 與 `ARCHITECTURE.md` 建置 `/android`（含 Foreground Service、`isMock`、震動、CameraX 掃碼與 AdMob 測試版）。
  - 進行 Android + iPhone 跨平台混打實測。
- **Phase 3：發布與 Google Play 12 人封測**
  - 於 `aidot.me` 上線官網與 APK 下載頁。
  - 簽署 `.aab` 提交 Google Play 封閉測試，揪團實玩滿足 12 名測試者連續 14 天條件後正式上架。

---

## 8. 已知限制（v1 接受）

1. **身分可被冒充**：`deviceId` 即身分憑證且以 `playerId` 公開，他人可複製連線冒充。團康情境下房主開局前現場點名、開局後禁止加入、範圍外會被判出局，風險可接受；若實際發生再改為 Server 簽發 `sessionToken`。
2. **踢除可規避**：被 `KICK` 者可更換 `deviceId` 以新身分加入（僅限 `LOBBY`）。
3. **Web / iOS 無虛擬定位偵測**：僅 Android 可回報 `isMock`；Web 端防作弊只靠速度校驗。
4. **QR 可被手打**：QR 字串格式公開，理論上可依 `playerId` 與口頭報出的 PIN 手動組出；距離校驗為主要防線。
5. **狀態全存記憶體**：Server 重啟或部署時，所有進行中的房間與對局會消失。
