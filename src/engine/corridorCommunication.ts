import {
  CORRIDOR_BROADCAST_TARGET,
  CORRIDOR_MESSAGE_SCHEMA_VERSION,
  CorridorCommunicationMetrics,
  CorridorCommunicationSnapshot,
  CorridorMessage,
  CorridorMessagePayloadMap,
  CorridorMessageReceipt,
  CorridorMessageTarget,
  CorridorMessageType,
  CorridorNodeCommHealth,
  DownstreamStatusMessagePayload,
  EmergencyTelemetryMessagePayload,
  GreenWaveRecommendationMessagePayload,
  HeartbeatMessagePayload,
  NodeConnectivityStatus,
  PlatoonDetectedMessagePayload,
  QueueUpdateMessagePayload,
  SignalStatusMessagePayload,
  TrafficTelemetryMessagePayload,
} from '../types/traffic';

const VALID_MESSAGE_TYPES: ReadonlySet<CorridorMessageType> = new Set([
  'TRAFFIC_TELEMETRY',
  'QUEUE_UPDATE',
  'SIGNAL_STATUS',
  'DOWNSTREAM_STATUS',
  'HEARTBEAT',
  'PLATOON_DETECTED',
  'GREEN_WAVE_RECOMMENDATION',
  'EMERGENCY_TELEMETRY',
]);

const VALID_DIRECTIONS = new Set(['north', 'south', 'east', 'west']);
const VALID_PLATOON_CONFIDENCE = new Set(['low', 'medium', 'high', 'unavailable']);
const VALID_EMERGENCY_CATEGORIES = new Set(['ambulance', 'fire_truck', 'police']);
const VALID_EMERGENCY_STATUSES = new Set([
  'detected',
  'approaching',
  'in_transit',
  'arrived',
  'cleared',
  'expired',
]);

const VALID_SIGNAL_PHASES = new Set([
  'NORTH_SOUTH_GREEN',
  'NORTH_SOUTH_YELLOW',
  'ALL_RED',
  'EAST_WEST_GREEN',
  'EAST_WEST_YELLOW',
]);

const VALID_STRATEGIES = new Set(['fixed', 'webster', 'predictive']);

export interface PublishMessageResult {
  accepted: boolean;
  deliveredTo: string[];
  rejectionReason: string | null;
}

/**
 * Transport seam allowing future external transports (WebSocket, MQTT, HTTP)
 * to replace the in-memory deterministic bus without changing controllers.
 */
export interface CorridorMessageTransport {
  publish(message: CorridorMessage, currentSimSec: number): PublishMessageResult;
  getDeliveredMessages(intersectionId: string, limit?: number): CorridorMessage[];
  getLatestByType<T extends CorridorMessageType>(
    sourceIntersectionId: string,
    messageType: T
  ): CorridorMessage<T> | null;
  getHealthSnapshot(currentSimSec: number): CorridorCommunicationSnapshot;
  setTransportAvailable(available: boolean, reason?: string): void;
  reset(): void;
}

export interface InMemoryCommunicationOptions {
  intersectionIds: string[];
  maxMessageAgeSec?: number;
  maxReceiptHistory?: number;
  maxInboxPerNode?: number;
}

/**
 * Builds a deterministic, schema-versioned corridor message bound to simulation time.
 */
export function createCorridorMessage<T extends CorridorMessageType>(params: {
  sourceIntersectionId: string;
  destination: CorridorMessageTarget;
  messageType: T;
  simulationSecond: number;
  sequenceNumber: number;
  payload: CorridorMessagePayloadMap[T];
}): CorridorMessage<T> {
  const { sourceIntersectionId, destination, messageType, simulationSecond, sequenceNumber, payload } = params;
  return {
    messageId: `msg-${sourceIntersectionId}-${messageType}-${simulationSecond}-${sequenceNumber}`,
    sourceIntersectionId,
    destination,
    messageType,
    simulationSecond,
    sequenceNumber,
    schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
    payload,
  };
}

/**
 * Serializes a corridor message to deterministic JSON.
 */
export function serializeCorridorMessage(message: CorridorMessage): string {
  return JSON.stringify(message);
}

/**
 * Deserializes a JSON corridor message frame safely.
 */
export function deserializeCorridorMessage(raw: string): CorridorMessage | null {
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }
    return parsed as CorridorMessage;
  } catch {
    return null;
  }
}

function isFiniteNonNeg(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0;
}

function isFiniteNonNegOrNull(val: unknown): val is number | null {
  return val === null || isFiniteNonNeg(val);
}

function isValidDirectionRecord(rec: unknown): boolean {
  if (!rec || typeof rec !== 'object') return false;
  const r = rec as Record<string, unknown>;
  return (
    isFiniteNonNeg(r.north) &&
    isFiniteNonNeg(r.south) &&
    isFiniteNonNeg(r.east) &&
    isFiniteNonNeg(r.west)
  );
}

function isValidPayload(messageType: CorridorMessageType, payload: unknown, simSec: number): boolean {
  if (!payload || typeof payload !== 'object') return false;
  const p = payload as Record<string, unknown>;
  if (p.simulationSecond !== simSec) return false;

  switch (messageType) {
    case 'TRAFFIC_TELEMETRY': {
      const t = p as unknown as TrafficTelemetryMessagePayload;
      return (
        isValidDirectionRecord(t.queuesByDirection) &&
        isValidDirectionRecord(t.densityByDirection) &&
        isFiniteNonNeg(t.totalQueued) &&
        isFiniteNonNeg(t.maxDensityPct) &&
        isFiniteNonNeg(t.averageWaitTimeSec) &&
        isFiniteNonNegOrNull(t.arrivalsThisSec) &&
        isFiniteNonNegOrNull(t.departuresThisSec) &&
        isFiniteNonNegOrNull(t.arrivalRatePerMin) &&
        isFiniteNonNegOrNull(t.departureRatePerMin)
      );
    }
    case 'QUEUE_UPDATE': {
      const q = p as unknown as QueueUpdateMessagePayload;
      return (
        isValidDirectionRecord(q.queuesByDirection) &&
        isValidDirectionRecord(q.densityByDirection) &&
        isFiniteNonNeg(q.totalQueued) &&
        isFiniteNonNeg(q.maxDensityPct) &&
        isFiniteNonNeg(q.averageWaitTimeSec)
      );
    }
    case 'SIGNAL_STATUS': {
      const s = p as unknown as SignalStatusMessagePayload;
      return (
        VALID_SIGNAL_PHASES.has(s.currentPhase) &&
        VALID_SIGNAL_PHASES.has(s.targetPhase) &&
        isFiniteNonNeg(s.phaseTimeElapsedSec) &&
        isFiniteNonNegOrNull(s.remainingGreenTimeSec) &&
        typeof s.emergencyActive === 'boolean' &&
        VALID_STRATEGIES.has(s.optimizationStrategy)
      );
    }
    case 'DOWNSTREAM_STATUS': {
      const d = p as unknown as DownstreamStatusMessagePayload;
      return (
        typeof d.downstreamIntersectionId === 'string' &&
        d.downstreamIntersectionId.length > 0 &&
        typeof d.linkId === 'string' &&
        d.linkId.length > 0 &&
        isFiniteNonNegOrNull(d.downstreamQueueTotal) &&
        isFiniteNonNegOrNull(d.downstreamApproachQueue) &&
        isFiniteNonNegOrNull(d.downstreamDensityPct) &&
        isFiniteNonNeg(d.inTransitCount)
      );
    }
    case 'HEARTBEAT': {
      const h = p as unknown as HeartbeatMessagePayload;
      return VALID_STRATEGIES.has(h.optimizationStrategy) && typeof h.emergencyActive === 'boolean';
    }
    case 'PLATOON_DETECTED': {
      const pt = p as unknown as PlatoonDetectedMessagePayload;
      return (
        typeof pt.platoonId === 'string' &&
        pt.platoonId.length > 0 &&
        typeof pt.originIntersectionId === 'string' &&
        pt.originIntersectionId.length > 0 &&
        typeof pt.destinationIntersectionId === 'string' &&
        pt.destinationIntersectionId.length > 0 &&
        typeof pt.linkId === 'string' &&
        pt.linkId.length > 0 &&
        VALID_DIRECTIONS.has(pt.direction) &&
        Number.isInteger(pt.estimatedVehicleCount) &&
        pt.estimatedVehicleCount >= 1 &&
        isFiniteNonNeg(pt.departureSecond) &&
        (pt.expectedArrivalSecond === null ||
          (isFiniteNonNeg(pt.expectedArrivalSecond) && pt.expectedArrivalSecond >= pt.departureSecond)) &&
        VALID_PLATOON_CONFIDENCE.has(pt.confidenceLevel) &&
        (pt.confidenceScore === null ||
          (typeof pt.confidenceScore === 'number' &&
            Number.isFinite(pt.confidenceScore) &&
            pt.confidenceScore >= 0 &&
            pt.confidenceScore <= 1))
      );
    }
    case 'GREEN_WAVE_RECOMMENDATION': {
      const gw = p as unknown as GreenWaveRecommendationMessagePayload;
      const axisMatchesDirection =
        (gw.direction === 'north' || gw.direction === 'south')
          ? gw.targetPhase === 'NORTH_SOUTH'
          : gw.targetPhase === 'EAST_WEST';
      return (
        typeof gw.recommendationId === 'string' &&
        gw.recommendationId.length > 0 &&
        typeof gw.platoonId === 'string' &&
        gw.platoonId.length > 0 &&
        typeof gw.originIntersectionId === 'string' &&
        gw.originIntersectionId.length > 0 &&
        typeof gw.targetIntersectionId === 'string' &&
        gw.targetIntersectionId.length > 0 &&
        VALID_DIRECTIONS.has(gw.direction) &&
        axisMatchesDirection &&
        isFiniteNonNeg(gw.expectedArrivalSecond) &&
        isFiniteNonNeg(gw.recommendedGreenStartSec) &&
        isFiniteNonNeg(gw.recommendedGreenEndSec) &&
        gw.recommendedGreenEndSec > gw.recommendedGreenStartSec &&
        isFiniteNonNeg(gw.recommendedGreenDurationSec) &&
        gw.recommendedGreenDurationSec >= 1 &&
        isFiniteNonNeg(gw.expiresAtSimSec) &&
        gw.expiresAtSimSec >= simSec &&
        typeof gw.confidenceScore === 'number' &&
        Number.isFinite(gw.confidenceScore) &&
        gw.confidenceScore >= 0 &&
        gw.confidenceScore <= 1 &&
        VALID_PLATOON_CONFIDENCE.has(gw.confidenceLevel) &&
        gw.confidenceLevel !== 'unavailable' &&
        typeof gw.explanation === 'string' &&
        gw.explanation.length > 0
      );
    }
    case 'EMERGENCY_TELEMETRY': {
      const em = p as unknown as EmergencyTelemetryMessagePayload;
      return (
        em.schemaVersion === CORRIDOR_MESSAGE_SCHEMA_VERSION &&
        typeof em.vehicleId === 'string' &&
        em.vehicleId.trim().length > 0 &&
        VALID_EMERGENCY_CATEGORIES.has(em.category) &&
        typeof em.currentIntersectionId === 'string' &&
        em.currentIntersectionId.trim().length > 0 &&
        VALID_DIRECTIONS.has(em.travelDirection) &&
        (em.intendedNextIntersectionId === null ||
          (typeof em.intendedNextIntersectionId === 'string' &&
            em.intendedNextIntersectionId.trim().length > 0 &&
            em.intendedNextIntersectionId !== em.currentIntersectionId)) &&
        isFiniteNonNeg(em.detectionTimestampSec) &&
        isFiniteNonNeg(em.lastUpdateTimestampSec) &&
        em.lastUpdateTimestampSec >= em.detectionTimestampSec &&
        em.lastUpdateTimestampSec <= simSec &&
        (em.estimatedArrivalSecond === null ||
          (isFiniteNonNeg(em.estimatedArrivalSecond) &&
            em.estimatedArrivalSecond >= em.detectionTimestampSec)) &&
        VALID_EMERGENCY_STATUSES.has(em.trackingStatus)
      );
    }
    default:
      return false;
  }
}

function cloneMessage<T extends CorridorMessageType>(msg: CorridorMessage<T>): CorridorMessage<T> {
  return JSON.parse(JSON.stringify(msg)) as CorridorMessage<T>;
}

/**
 * Deterministic, bounded in-memory corridor communication service.
 * Enforces schema validation, unknown-node rejection, staleness filtering,
 * duplicate/out-of-order protection, and isolated per-node delivery queues.
 */
export class InMemoryCorridorCommunicationService implements CorridorMessageTransport {
  private readonly registeredIds: string[];
  private readonly registeredSet: Set<string>;
  private readonly maxMessageAgeSec: number;
  private readonly maxReceiptHistory: number;
  private readonly maxInboxPerNode: number;

  private serviceAvailable: boolean = true;
  private lastError: string | null = null;
  private lastSuccessfulCommSimSec: number | null = null;
  private totalPublished: number = 0;
  private totalDelivered: number = 0;
  private totalRejected: number = 0;
  private totalDuplicates: number = 0;
  private totalStale: number = 0;

  private lastSeqBySource: Map<string, number> = new Map();
  private seenIdsBySource: Map<string, string[]> = new Map();
  private consecutiveErrorsByNode: Map<string, number> = new Map();
  private nodeStats: Map<string, CorridorNodeCommHealth> = new Map();
  private inboxByNode: Map<string, CorridorMessage[]> = new Map();
  private latestBySourceType: Map<string, CorridorMessage> = new Map();
  private receiptHistory: CorridorMessageReceipt[] = [];

  constructor(options: InMemoryCommunicationOptions) {
    this.registeredIds = [...options.intersectionIds];
    this.registeredSet = new Set(this.registeredIds);
    this.maxMessageAgeSec = Math.max(0, options.maxMessageAgeSec ?? 5);
    this.maxReceiptHistory = Math.max(5, options.maxReceiptHistory ?? 60);
    this.maxInboxPerNode = Math.max(5, options.maxInboxPerNode ?? 30);
    this.initializeNodeMaps();
  }

  private initializeNodeMaps(): void {
    this.lastSeqBySource.clear();
    this.seenIdsBySource.clear();
    this.consecutiveErrorsByNode.clear();
    this.nodeStats.clear();
    this.inboxByNode.clear();
    this.latestBySourceType.clear();

    this.registeredIds.forEach((id) => {
      this.lastSeqBySource.set(id, 0);
      this.seenIdsBySource.set(id, []);
      this.consecutiveErrorsByNode.set(id, 0);
      this.inboxByNode.set(id, []);
      this.nodeStats.set(id, {
        intersectionId: id,
        status: 'offline',
        lastPublishedSimSec: null,
        lastDeliveredSimSec: null,
        lastSequenceNumber: 0,
        messagesPublished: 0,
        messagesDelivered: 0,
        messagesRejected: 0,
        duplicateMessages: 0,
        staleMessages: 0,
      });
    });
  }

  public setTransportAvailable(available: boolean, reason?: string): void {
    this.serviceAvailable = available;
    this.lastError = available ? null : reason ?? 'Communication transport unavailable';
  }

  private recordRejection(
    message: CorridorMessage,
    reason: string,
    flags?: { isDuplicate?: boolean; isStale?: boolean }
  ): PublishMessageResult {
    this.totalRejected += 1;
    if (flags?.isDuplicate) this.totalDuplicates += 1;
    if (flags?.isStale) this.totalStale += 1;

    const sourceStats = this.nodeStats.get(message?.sourceIntersectionId);
    if (sourceStats) {
      sourceStats.messagesRejected += 1;
      if (flags?.isDuplicate) sourceStats.duplicateMessages += 1;
      if (flags?.isStale) sourceStats.staleMessages += 1;
      this.consecutiveErrorsByNode.set(
        message.sourceIntersectionId,
        (this.consecutiveErrorsByNode.get(message.sourceIntersectionId) ?? 0) + 1
      );
    }

    if (message && typeof message === 'object') {
      this.receiptHistory.push({
        message: cloneMessage(message),
        deliveredTo: [],
        accepted: false,
        rejectionReason: reason,
      });
      if (this.receiptHistory.length > this.maxReceiptHistory) {
        this.receiptHistory.shift();
      }
    }

    return {
      accepted: false,
      deliveredTo: [],
      rejectionReason: reason,
    };
  }

  public publish(message: CorridorMessage, currentSimSec: number): PublishMessageResult {
    if (!this.serviceAvailable) {
      return this.recordRejection(message, this.lastError ?? 'TRANSPORT_UNAVAILABLE');
    }

    if (!message || typeof message !== 'object') {
      return this.recordRejection(message, 'MALFORMED_ENVELOPE');
    }

    const {
      messageId,
      sourceIntersectionId,
      destination,
      messageType,
      simulationSecond,
      sequenceNumber,
      schemaVersion,
      payload,
    } = message;

    if (typeof messageId !== 'string' || messageId.length === 0) {
      return this.recordRejection(message, 'MISSING_MESSAGE_ID');
    }
    if (schemaVersion !== CORRIDOR_MESSAGE_SCHEMA_VERSION) {
      return this.recordRejection(message, 'UNSUPPORTED_SCHEMA_VERSION');
    }
    if (!VALID_MESSAGE_TYPES.has(messageType)) {
      return this.recordRejection(message, `UNKNOWN_MESSAGE_TYPE:${String(messageType)}`);
    }
    if (typeof sourceIntersectionId !== 'string' || !this.registeredSet.has(sourceIntersectionId)) {
      return this.recordRejection(message, `UNKNOWN_SOURCE_INTERSECTION:${String(sourceIntersectionId)}`);
    }
    if (
      typeof destination !== 'string' ||
      (destination !== CORRIDOR_BROADCAST_TARGET && !this.registeredSet.has(destination))
    ) {
      return this.recordRejection(message, `UNKNOWN_DESTINATION_INTERSECTION:${String(destination)}`);
    }
    if (destination === sourceIntersectionId) {
      return this.recordRejection(message, 'SELF_ADDRESSED_DESTINATION');
    }
    if (!Number.isInteger(simulationSecond) || simulationSecond < 0) {
      return this.recordRejection(message, 'INVALID_SIMULATION_TIMESTAMP');
    }
    if (!Number.isInteger(sequenceNumber) || sequenceNumber < 1) {
      return this.recordRejection(message, 'INVALID_SEQUENCE_NUMBER');
    }
    if (!isValidPayload(messageType, payload, simulationSecond)) {
      return this.recordRejection(message, 'MALFORMED_PAYLOAD');
    }

    if (messageType === 'PLATOON_DETECTED') {
      const pt = payload as PlatoonDetectedMessagePayload;
      if (
        pt.originIntersectionId !== sourceIntersectionId ||
        !this.registeredSet.has(pt.destinationIntersectionId) ||
        pt.originIntersectionId === pt.destinationIntersectionId ||
        (destination !== CORRIDOR_BROADCAST_TARGET && pt.destinationIntersectionId !== destination) ||
        pt.departureSecond > simulationSecond
      ) {
        return this.recordRejection(message, 'PLATOON_ROUTING_MISMATCH');
      }
    }

    if (messageType === 'GREEN_WAVE_RECOMMENDATION') {
      const gw = payload as GreenWaveRecommendationMessagePayload;
      if (
        gw.originIntersectionId !== sourceIntersectionId ||
        !this.registeredSet.has(gw.targetIntersectionId) ||
        gw.originIntersectionId === gw.targetIntersectionId ||
        (destination !== CORRIDOR_BROADCAST_TARGET && gw.targetIntersectionId !== destination)
      ) {
        return this.recordRejection(message, 'GREEN_WAVE_ROUTING_MISMATCH');
      }
      if (currentSimSec > gw.expiresAtSimSec) {
        return this.recordRejection(
          message,
          `RECOMMENDATION_EXPIRED:${currentSimSec}>${gw.expiresAtSimSec}`,
          { isStale: true }
        );
      }
    }

    const age = currentSimSec - simulationSecond;
    if (!Number.isFinite(age) || age < 0) {
      return this.recordRejection(message, 'FUTURE_MESSAGE_TIMESTAMP', { isStale: true });
    }
    if (age > this.maxMessageAgeSec) {
      return this.recordRejection(message, `STALE_MESSAGE:${age}s>${this.maxMessageAgeSec}s`, {
        isStale: true,
      });
    }

    const lastSeq = this.lastSeqBySource.get(sourceIntersectionId) ?? 0;
    const seenIds = this.seenIdsBySource.get(sourceIntersectionId) ?? [];
    if (sequenceNumber === lastSeq || seenIds.includes(messageId)) {
      return this.recordRejection(message, `DUPLICATE_MESSAGE:${sequenceNumber}`, {
        isDuplicate: true,
      });
    }
    if (sequenceNumber < lastSeq) {
      return this.recordRejection(message, `OUT_OF_ORDER_SEQUENCE:${sequenceNumber}<${lastSeq}`);
    }

    // Valid, fresh, in-order message -> update tracking & deliver exclusively to target peer(s)
    const cloned = cloneMessage(message);
    this.lastSeqBySource.set(sourceIntersectionId, sequenceNumber);
    seenIds.push(messageId);
    if (seenIds.length > 100) {
      seenIds.shift();
    }

    const targets =
      destination === CORRIDOR_BROADCAST_TARGET
        ? this.registeredIds.filter((id) => id !== sourceIntersectionId)
        : [destination];

    this.totalPublished += 1;
    this.totalDelivered += targets.length;
    this.lastSuccessfulCommSimSec = simulationSecond;
    this.consecutiveErrorsByNode.set(sourceIntersectionId, 0);

    const sourceStats = this.nodeStats.get(sourceIntersectionId);
    if (sourceStats) {
      sourceStats.messagesPublished += 1;
      sourceStats.lastPublishedSimSec = simulationSecond;
      sourceStats.lastSequenceNumber = sequenceNumber;
    }

    targets.forEach((targetId) => {
      const inbox = this.inboxByNode.get(targetId);
      if (inbox) {
        inbox.push(cloneMessage(cloned));
        if (inbox.length > this.maxInboxPerNode) {
          inbox.shift();
        }
      }
      const targetStats = this.nodeStats.get(targetId);
      if (targetStats) {
        targetStats.messagesDelivered += 1;
        targetStats.lastDeliveredSimSec = simulationSecond;
      }
    });

    this.latestBySourceType.set(`${sourceIntersectionId}:${messageType}`, cloneMessage(cloned));

    this.receiptHistory.push({
      message: cloned,
      deliveredTo: targets,
      accepted: true,
      rejectionReason: null,
    });
    if (this.receiptHistory.length > this.maxReceiptHistory) {
      this.receiptHistory.shift();
    }

    return {
      accepted: true,
      deliveredTo: targets,
      rejectionReason: null,
    };
  }

  public getDeliveredMessages(intersectionId: string, limit: number = 30): CorridorMessage[] {
    const inbox = this.inboxByNode.get(intersectionId);
    if (!inbox || limit <= 0) return [];
    const sliceStart = Math.max(0, inbox.length - limit);
    return inbox.slice(sliceStart).map((msg) => cloneMessage(msg));
  }

  public getLatestByType<T extends CorridorMessageType>(
    sourceIntersectionId: string,
    messageType: T
  ): CorridorMessage<T> | null {
    const msg = this.latestBySourceType.get(`${sourceIntersectionId}:${messageType}`);
    return msg ? (cloneMessage(msg) as CorridorMessage<T>) : null;
  }

  private computeNodeStatus(nodeId: string, currentSimSec: number): NodeConnectivityStatus {
    if (!this.serviceAvailable) {
      return 'offline';
    }
    const stats = this.nodeStats.get(nodeId);
    if (!stats || stats.lastPublishedSimSec === null) {
      return 'offline';
    }
    const age = currentSimSec - stats.lastPublishedSimSec;
    if (age > this.maxMessageAgeSec) {
      return 'offline';
    }
    const errs = this.consecutiveErrorsByNode.get(nodeId) ?? 0;
    if (errs > 0 || age > 2) {
      return 'degraded';
    }
    return 'connected';
  }

  public getHealthSnapshot(currentSimSec: number): CorridorCommunicationSnapshot {
    const nodeHealth: Record<string, CorridorNodeCommHealth> = {};
    const connectedIntersectionIds: string[] = [];

    this.registeredIds.forEach((id) => {
      const stats = this.nodeStats.get(id)!;
      const status = this.computeNodeStatus(id, currentSimSec);
      if (status === 'connected') {
        connectedIntersectionIds.push(id);
      }
      nodeHealth[id] = {
        ...stats,
        status,
      };
    });

    const latestTelemetryByIntersection: Record<string, TrafficTelemetryMessagePayload> = {};
    const latestSignalStatusByIntersection: Record<string, SignalStatusMessagePayload> = {};

    this.registeredIds.forEach((id) => {
      const telemetry = this.getLatestByType(id, 'TRAFFIC_TELEMETRY');
      if (telemetry) {
        latestTelemetryByIntersection[id] = telemetry.payload;
      }
      const sig = this.getLatestByType(id, 'SIGNAL_STATUS');
      if (sig) {
        latestSignalStatusByIntersection[id] = sig.payload;
      }
    });

    const metrics: CorridorCommunicationMetrics = {
      messagesPublished: this.totalPublished,
      messagesDelivered: this.totalDelivered,
      messagesRejected: this.totalRejected,
      duplicateMessages: this.totalDuplicates,
      staleMessages: this.totalStale,
      lastSuccessfulCommSimSec: this.lastSuccessfulCommSimSec,
      serviceAvailable: this.serviceAvailable,
      lastError: this.lastError,
      nodeHealth,
    };

    return {
      schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
      simulationSecond: currentSimSec,
      connectedIntersectionIds,
      metrics,
      recentMessages: this.receiptHistory.slice(-12).map((r) => ({
        message: cloneMessage(r.message),
        deliveredTo: [...r.deliveredTo],
        accepted: r.accepted,
        rejectionReason: r.rejectionReason,
      })),
      latestTelemetryByIntersection,
      latestSignalStatusByIntersection,
    };
  }

  public reset(): void {
    this.lastError = null;
    this.serviceAvailable = true;
    this.lastSuccessfulCommSimSec = null;
    this.totalPublished = 0;
    this.totalDelivered = 0;
    this.totalRejected = 0;
    this.totalDuplicates = 0;
    this.totalStale = 0;
    this.receiptHistory = [];
    this.initializeNodeMaps();
  }
}
