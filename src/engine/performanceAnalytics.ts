import {
  BenchmarkConfigSpec,
  BenchmarkScenarioProfile,
  BenchmarkSuiteResult,
  CORRIDOR_MESSAGE_SCHEMA_VERSION,
  FeatureImpactComparison,
  HistoricalRecord,
  IntersectionPerformanceReport,
  LiveCorridorPerformanceTelemetry,
  OptimizationStrategy,
  PerformanceAnalyticsSnapshot,
  PerformanceCongestionMetrics,
  PerformanceCorridorMetrics,
  PerformanceEfficiencyMetrics,
  PerformanceEmergencyMetrics,
  SimulationConfig,
  StrategyPerformanceReport,
  StrategyVariabilityStats,
} from '../types/traffic';

const CORRIDOR_NODE_IDS = ['int-01', 'int-02', 'int-03'] as const;
const MAX_BENCHMARK_RUNS = 12;

const SCENARIO_TO_ARRIVAL: Record<BenchmarkScenarioProfile, SimulationConfig['arrivalRateLevel']> = {
  moderate: 'moderate',
  rush_hour: 'rush_hour',
  high_congestion: 'incident',
};

function roundTo(v: number, decimals: number): number {
  const f = Math.pow(10, decimals);
  const r = Math.round(v * f) / f;
  return r === 0 ? 0 : r;
}

function stdDev(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((s, x) => s + (x - mean) * (x - mean), 0) / values.length;
  return roundTo(Math.sqrt(variance), 2);
}

/**
 * Computes normalized intersection performance comparison reports without
 * double-counting unique corridor exits vs per-intersection passes.
 */
export function buildIntersectionPerformanceReports(params: {
  records: HistoricalRecord[];
  liveTelemetry: LiveCorridorPerformanceTelemetry;
}): IntersectionPerformanceReport[] {
  const { records, liveTelemetry } = params;
  const totalPassesAll = records.length > 0
    ? CORRIDOR_NODE_IDS.reduce((sum, nid) => {
        const nodeRecs = records.filter((r) => r.intersectionId === nid);
        const latest = nodeRecs.length > 0 ? nodeRecs[nodeRecs.length - 1] : null;
        return sum + (latest ? latest.cumulativeVehiclesServed : 0);
      }, 0)
    : 0;

  const avgQByNode: Record<string, number> = {};
  let sumAvgQ = 0;

  const baseReports: IntersectionPerformanceReport[] = CORRIDOR_NODE_IDS.map((nodeId) => {
    const nodeRecs = records.filter((r) => r.intersectionId === nodeId);
    const cnt = nodeRecs.length;
    const latest = cnt > 0 ? nodeRecs[cnt - 1] : null;
    const totalServed = latest ? latest.cumulativeVehiclesServed : 0;
    const avgQ = cnt > 0 ? roundTo(nodeRecs.reduce((s, r) => s + r.totalQueueLength, 0) / cnt, 1) : 0;
    const maxQ = Math.max(
      liveTelemetry.maxQueueByNode[nodeId] ?? 0,
      nodeRecs.reduce((mx, r) => Math.max(mx, r.totalQueueLength), 0)
    );
    const avgW = cnt > 0 ? roundTo(nodeRecs.reduce((s, r) => s + r.averageWaitTimeSec, 0) / cnt, 1) : 0;
    const maxW = liveTelemetry.maxWaitByNode[nodeId] ?? 0;
    const avgD = cnt > 0 ? roundTo(nodeRecs.reduce((s, r) => s + r.trafficDensityPct, 0) / cnt, 1) : 0;
    const congCnt = nodeRecs.filter((r) => r.congestionLevel === 'HIGH' || r.congestionLevel === 'CRITICAL').length;
    const congFreq = cnt > 0 ? roundTo((congCnt / cnt) * 100, 1) : 0;
    const spillbacks = nodeRecs.reduce((s, r) => s + r.spillbackEventCount, 0);
    const emgs = nodeRecs.reduce((s, r) => s + r.emergencyEventCount, 0);
    const bottleneckScore = roundTo(congFreq * 0.6 + avgW * 0.8 + avgQ * 0.5, 1);

    avgQByNode[nodeId] = avgQ;
    sumAvgQ += avgQ;

    return {
      intersectionId: nodeId,
      recordCount: cnt,
      totalServed,
      throughputSharePct: totalPassesAll > 0 ? roundTo((totalServed / totalPassesAll) * 100, 1) : 0,
      avgQueueLength: avgQ,
      maxQueueLength: maxQ,
      queueSharePct: 0,
      avgWaitTimeSec: avgW,
      maxWaitTimeSec: maxW,
      avgDensityPct: avgD,
      congestionFrequencyPct: congFreq,
      spillbackIncidents: spillbacks,
      emergencyActivations: emgs,
      bottleneckScore,
      roles: [],
    };
  });

  baseReports.forEach((rep) => {
    rep.queueSharePct = sumAvgQ > 0 ? roundTo((avgQByNode[rep.intersectionId] / sumAvgQ) * 100, 1) : 0;
  });

  const active = baseReports.filter((r) => r.recordCount > 0);
  if (active.length > 0) {
    const hiTp = active.slice().sort((a, b) => b.totalServed - a.totalServed || a.intersectionId.localeCompare(b.intersectionId))[0];
    const hiWait = active.slice().sort((a, b) => b.avgWaitTimeSec - a.avgWaitTimeSec || a.intersectionId.localeCompare(b.intersectionId))[0];
    const hiCong = active.slice().sort((a, b) => b.congestionFrequencyPct - a.congestionFrequencyPct || a.intersectionId.localeCompare(b.intersectionId))[0];
    const bottleneck = active.slice().sort((a, b) => b.bottleneckScore - a.bottleneckScore || a.intersectionId.localeCompare(b.intersectionId))[0];

    hiTp.roles.push('Highest Throughput');
    hiWait.roles.push('Highest Avg Wait');
    hiCong.roles.push('Most Congested');
    bottleneck.roles.push('Primary Bottleneck');
  }

  return baseReports;
}

/**
 * Evaluates full Stage 7.4 metrics from Stage 7.3 historical records + live corridor counters.
 * Never fabricates unavailable metrics: returns null when transit/emergency support is absent.
 */
export function evaluateSingleRunPerformance(params: {
  strategy: OptimizationStrategy;
  epochRecords: HistoricalRecord[];
  liveTelemetry: LiveCorridorPerformanceTelemetry;
  collectionIntervalSec: number;
  dataOrigin: 'controlled_benchmark' | 'historical_observation';
  runCount?: number;
  variability?: StrategyVariabilityStats | null;
}): StrategyPerformanceReport {
  const {
    strategy,
    epochRecords,
    liveTelemetry,
    collectionIntervalSec,
    dataOrigin,
    runCount = 1,
    variability = null,
  } = params;

  const cnt = epochRecords.length;
  const durationSec = Math.max(0, liveTelemetry.durationSec);
  const durationMin = durationSec > 0 ? durationSec / 60 : 0;

  const avgQ = cnt > 0 ? roundTo(epochRecords.reduce((s, r) => s + r.totalQueueLength, 0) / cnt, 1) : 0;
  const maxQ = Math.max(
    0,
    ...Object.values(liveTelemetry.maxQueueByNode),
    ...epochRecords.map((r) => r.totalQueueLength)
  );
  const avgW = cnt > 0 ? roundTo(epochRecords.reduce((s, r) => s + r.averageWaitTimeSec, 0) / cnt, 1) : 0;
  const maxW = Math.max(0, ...Object.values(liveTelemetry.maxWaitByNode));
  const avgD = cnt > 0 ? roundTo(epochRecords.reduce((s, r) => s + r.trafficDensityPct, 0) / cnt, 1) : 0;
  const maxD = epochRecords.reduce((mx, r) => Math.max(mx, r.trafficDensityPct), 0);

  const uniqueServed = liveTelemetry.uniqueCorridorVehiclesServed;
  const passesServed = liveTelemetry.intersectionPassesServed;
  const efficiency: PerformanceEfficiencyMetrics = {
    uniqueCorridorVehiclesServed: uniqueServed,
    intersectionPassesServed: passesServed,
    avgThroughputPerMin: durationMin > 0 ? roundTo(uniqueServed / durationMin, 1) : 0,
    avgQueueLength: avgQ,
    maxQueueLength: maxQ,
    avgWaitTimeSec: avgW,
    maxWaitTimeSec: maxW,
    avgDensityPct: avgD,
    maxDensityPct: maxD,
  };

  const congIntervals = epochRecords.filter(
    (r) => r.congestionLevel === 'HIGH' || r.congestionLevel === 'CRITICAL'
  ).length;
  const congDistinctSeconds = new Set(
    epochRecords
      .filter((r) => r.congestionLevel === 'HIGH' || r.congestionLevel === 'CRITICAL')
      .map((r) => r.simulationSecond)
  ).size;
  const congestion: PerformanceCongestionMetrics = {
    congestionIntervals: congIntervals,
    congestionDurationSec: congDistinctSeconds * collectionIntervalSec,
    congestionFrequencyPct: cnt > 0 ? roundTo((congIntervals / cnt) * 100, 1) : 0,
    spillbackIncidents: epochRecords.reduce((s, r) => s + r.spillbackEventCount, 0),
    downstreamSaturationDurationSec: liveTelemetry.saturationSecondsTotal,
  };

  const emTotal = liveTelemetry.emergencyUnitsTotal;
  const emDone = liveTelemetry.emergencyUnitsCompleted;
  const respSamples = liveTelemetry.emergencyResponseTimeSamplesSec;
  const clearSamples = liveTelemetry.emergencyClearanceTimeSamplesSec;
  const emergency: PerformanceEmergencyMetrics = {
    totalEmergencyUnits: emTotal,
    completedEmergencyUnits: emDone,
    emergencyCompletionRatePct: emTotal > 0 ? roundTo((emDone / emTotal) * 100, 1) : null,
    avgEmergencyResponseTimeSec:
      respSamples.length > 0 ? roundTo(respSamples.reduce((a, b) => a + b, 0) / respSamples.length, 1) : null,
    avgEmergencyClearanceTimeSec:
      clearSamples.length > 0 ? roundTo(clearSamples.reduce((a, b) => a + b, 0) / clearSamples.length, 1) : null,
    emergencyPreemptionActivations: liveTelemetry.emergencyPreemptionActivations,
    safetyInvariantViolations: liveTelemetry.safetyInvariantViolations,
  };

  const trCount = liveTelemetry.transitArrivalsCount;
  const platoonTotal = liveTelemetry.platoonDetectedCount;
  const platoonArrived = liveTelemetry.platoonArrivedCount;
  const plVehTotal = liveTelemetry.platoonVehiclesArrivedTotal;
  const plVehGreen = liveTelemetry.platoonVehiclesArrivedOnGreen;

  const corridor: PerformanceCorridorMetrics = {
    transitArrivalsCount: trCount,
    avgCorridorTravelTimeSec:
      trCount > 0 ? roundTo(liveTelemetry.transitTravelTimeSumSec / trCount, 1) : null,
    platoonArrivalRatePct:
      platoonTotal > 0 ? roundTo((platoonArrived / platoonTotal) * 100, 1) : null,
    greenWaveArrivalRatePct:
      plVehTotal > 0 ? roundTo((plVehGreen / plVehTotal) * 100, 1) : null,
    stopsPerVehicle:
      trCount > 0 ? roundTo(liveTelemetry.transitStopsOnArrivalCount / trCount, 2) : null,
  };

  const sufficientData = cnt >= 3 && durationSec >= collectionIntervalSec * 3;
  const confidenceNote =
    dataOrigin === 'controlled_benchmark'
      ? `Controlled simulation (${runCount} matched-seed run${runCount > 1 ? 's' : ''}, ${durationSec}s each); valid only for this scenario profile.`
      : sufficientData
      ? `Observational history (${cnt} intervals across ${durationSec}s in Epoch ${liveTelemetry.simulationEpoch}); non-causal.`
      : 'Insufficient intervals recorded for reliable strategy comparison.';

  return {
    strategy,
    sampleCount: cnt,
    runCount,
    durationSec,
    dataOrigin,
    sufficientData,
    efficiency,
    congestion,
    emergency,
    corridor,
    variability,
    confidenceNote,
  };
}

export interface BenchmarkRunExecutor {
  (params: {
    strategy: OptimizationStrategy;
    seed: number;
    durationSec: number;
    arrivalRateLevel: SimulationConfig['arrivalRateLevel'];
    collectionIntervalSec: number;
    greenWaveEnabled: boolean;
    enableSpillbackProtection: boolean;
    enableCorridorEmergencyPreemption: boolean;
    injectEmergencyAtSec?: number;
  }): {
    records: HistoricalRecord[];
    liveTelemetry: LiveCorridorPerformanceTelemetry;
    intersections: IntersectionPerformanceReport[];
  };
}

/**
 * Aggregates repeated matched-seed runs of one strategy deterministically with mean & std-dev.
 */
export function aggregateRepeatedStrategyRuns(
  strategy: OptimizationStrategy,
  runs: Array<{ records: HistoricalRecord[]; liveTelemetry: LiveCorridorPerformanceTelemetry }>,
  collectionIntervalSec: number
): StrategyPerformanceReport {
  const singleReports = runs.map((r) =>
    evaluateSingleRunPerformance({
      strategy,
      epochRecords: r.records,
      liveTelemetry: r.liveTelemetry,
      collectionIntervalSec,
      dataOrigin: 'controlled_benchmark',
    })
  );

  const n = singleReports.length;
  if (n === 1) {
    return singleReports[0];
  }

  const avgNum = (fn: (r: StrategyPerformanceReport) => number, dec = 1) =>
    roundTo(singleReports.reduce((s, r) => s + fn(r), 0) / n, dec);
  const avgNullable = (fn: (r: StrategyPerformanceReport) => number | null, dec = 1) => {
    const vals = singleReports.map(fn).filter((v): v is number => v !== null);
    return vals.length > 0 ? roundTo(vals.reduce((a, b) => a + b, 0) / vals.length, dec) : null;
  };

  const variability: StrategyVariabilityStats = {
    avgQueueStdDev: stdDev(singleReports.map((r) => r.efficiency.avgQueueLength)),
    avgWaitStdDev: stdDev(singleReports.map((r) => r.efficiency.avgWaitTimeSec)),
    throughputStdDev: stdDev(singleReports.map((r) => r.efficiency.uniqueCorridorVehiclesServed)),
  };

  const first = singleReports[0];
  return {
    strategy,
    sampleCount: singleReports.reduce((s, r) => s + r.sampleCount, 0),
    runCount: n,
    durationSec: first.durationSec,
    dataOrigin: 'controlled_benchmark',
    sufficientData: singleReports.every((r) => r.sufficientData),
    efficiency: {
      uniqueCorridorVehiclesServed: roundTo(avgNum((r) => r.efficiency.uniqueCorridorVehiclesServed, 0), 0),
      intersectionPassesServed: roundTo(avgNum((r) => r.efficiency.intersectionPassesServed, 0), 0),
      avgThroughputPerMin: avgNum((r) => r.efficiency.avgThroughputPerMin, 1),
      avgQueueLength: avgNum((r) => r.efficiency.avgQueueLength, 1),
      maxQueueLength: Math.max(...singleReports.map((r) => r.efficiency.maxQueueLength)),
      avgWaitTimeSec: avgNum((r) => r.efficiency.avgWaitTimeSec, 1),
      maxWaitTimeSec: Math.max(...singleReports.map((r) => r.efficiency.maxWaitTimeSec)),
      avgDensityPct: avgNum((r) => r.efficiency.avgDensityPct, 1),
      maxDensityPct: Math.max(...singleReports.map((r) => r.efficiency.maxDensityPct)),
    },
    congestion: {
      congestionIntervals: roundTo(avgNum((r) => r.congestion.congestionIntervals, 0), 0),
      congestionDurationSec: roundTo(avgNum((r) => r.congestion.congestionDurationSec, 0), 0),
      congestionFrequencyPct: avgNum((r) => r.congestion.congestionFrequencyPct, 1),
      spillbackIncidents: roundTo(avgNum((r) => r.congestion.spillbackIncidents, 0), 0),
      downstreamSaturationDurationSec: roundTo(avgNum((r) => r.congestion.downstreamSaturationDurationSec, 0), 0),
    },
    emergency: {
      totalEmergencyUnits: singleReports.reduce((s, r) => s + r.emergency.totalEmergencyUnits, 0),
      completedEmergencyUnits: singleReports.reduce((s, r) => s + r.emergency.completedEmergencyUnits, 0),
      emergencyCompletionRatePct: avgNullable((r) => r.emergency.emergencyCompletionRatePct, 1),
      avgEmergencyResponseTimeSec: avgNullable((r) => r.emergency.avgEmergencyResponseTimeSec, 1),
      avgEmergencyClearanceTimeSec: avgNullable((r) => r.emergency.avgEmergencyClearanceTimeSec, 1),
      emergencyPreemptionActivations: roundTo(avgNum((r) => r.emergency.emergencyPreemptionActivations, 0), 0),
      safetyInvariantViolations: singleReports.reduce((s, r) => s + r.emergency.safetyInvariantViolations, 0),
    },
    corridor: {
      transitArrivalsCount: roundTo(avgNum((r) => r.corridor.transitArrivalsCount, 0), 0),
      avgCorridorTravelTimeSec: avgNullable((r) => r.corridor.avgCorridorTravelTimeSec, 1),
      platoonArrivalRatePct: avgNullable((r) => r.corridor.platoonArrivalRatePct, 1),
      greenWaveArrivalRatePct: avgNullable((r) => r.corridor.greenWaveArrivalRatePct, 1),
      stopsPerVehicle: avgNullable((r) => r.corridor.stopsPerVehicle, 2),
    },
    variability,
    confidenceNote: `Controlled comparison across ${n} matched-seed runs (${first.durationSec}s each). Shows scenario-specific mean and std-dev; not proof of universal superiority.`,
  };
}

/**
 * Executes a full reproducible Stage 7.4 matched-seed suite across Fixed, Webster, and
 * Predictive plus controlled feature-impact A/B comparisons using safety-intact executors.
 */
export function runMatchedStrategyBenchmarkSuite(params: {
  config: BenchmarkConfigSpec;
  simulationEpoch: number;
  generatedAtSimSec: number;
  executor: BenchmarkRunExecutor;
  includeFeatureImpacts?: boolean;
}): BenchmarkSuiteResult {
  const { config, simulationEpoch, generatedAtSimSec, executor, includeFeatureImpacts = true } = params;
  const arrivalRateLevel = SCENARIO_TO_ARRIVAL[config.scenario];
  const repeatedRuns = Math.max(1, Math.min(5, Math.round(config.repeatedRuns)));

  const strategies: OptimizationStrategy[] = ['fixed', 'webster', 'predictive'];
  const strategyReports: StrategyPerformanceReport[] = [];
  let representativeIntersections: IntersectionPerformanceReport[] = [];

  for (const strategy of strategies) {
    const runsForStrat: Array<{
      records: HistoricalRecord[];
      liveTelemetry: LiveCorridorPerformanceTelemetry;
      intersections: IntersectionPerformanceReport[];
    }> = [];

    for (let rIdx = 0; rIdx < repeatedRuns; rIdx++) {
      const seed = config.baseSeed + rIdx * 1000;
      const runOut = executor({
        strategy,
        seed,
        durationSec: config.durationSec,
        arrivalRateLevel,
        collectionIntervalSec: config.collectionIntervalSec,
        greenWaveEnabled: strategy === 'fixed' ? false : config.greenWaveEnabled,
        enableSpillbackProtection: strategy === 'fixed' ? false : config.enableSpillbackProtection,
        enableCorridorEmergencyPreemption: config.enableCorridorEmergencyPreemption,
        injectEmergencyAtSec: 12,
      });
      runsForStrat.push(runOut);
    }

    strategyReports.push(
      aggregateRepeatedStrategyRuns(strategy, runsForStrat, config.collectionIntervalSec)
    );
    if (strategy === 'predictive') {
      representativeIntersections = runsForStrat[0].intersections;
    }
  }

  // Feature impact A/B comparisons under matched seed & predictive adaptive control
  const featureImpacts: FeatureImpactComparison[] = [];
  const toSummary = (rep: StrategyPerformanceReport) => ({
    uniqueVehiclesServed: rep.efficiency.uniqueCorridorVehiclesServed,
    avgQueueLength: rep.efficiency.avgQueueLength,
    avgWaitTimeSec: rep.efficiency.avgWaitTimeSec,
    congestionFrequencyPct: rep.congestion.congestionFrequencyPct,
    spillbackIncidents: rep.congestion.spillbackIncidents,
    greenWaveArrivalRatePct: rep.corridor.greenWaveArrivalRatePct,
    avgEmergencyClearanceSec: rep.emergency.avgEmergencyClearanceTimeSec,
    safetyViolations: rep.emergency.safetyInvariantViolations,
  });

  if (includeFeatureImpacts) {
    const featureSpecs: Array<{
      featureName: FeatureImpactComparison['featureName'];
      label: string;
      gwOn: boolean;
      gwOff: boolean;
      spOn: boolean;
      spOff: boolean;
      emOn: boolean;
      emOff: boolean;
    }> = [
      {
        featureName: 'green_wave',
        label: 'Green-Wave Coordination Impact (Predictive)',
        gwOn: true,
        gwOff: false,
        spOn: true,
        spOff: true,
        emOn: true,
        emOff: true,
      },
      {
        featureName: 'spillback_protection',
        label: 'Spillback Protection Impact (Predictive)',
        gwOn: true,
        gwOff: true,
        spOn: true,
        spOff: false,
        emOn: true,
        emOff: true,
      },
      {
        featureName: 'emergency_preemption',
        label: 'Corridor Emergency Preemption Impact (Stage 6.2)',
        gwOn: true,
        gwOff: true,
        spOn: true,
        spOff: true,
        emOn: true,
        emOff: false,
      },
    ];

    for (const fs of featureSpecs) {
      const onOut = executor({
        strategy: 'predictive',
        seed: config.baseSeed,
        durationSec: config.durationSec,
        arrivalRateLevel,
        collectionIntervalSec: config.collectionIntervalSec,
        greenWaveEnabled: fs.gwOn,
        enableSpillbackProtection: fs.spOn,
        enableCorridorEmergencyPreemption: fs.emOn,
        injectEmergencyAtSec: 12,
      });
      const offOut = executor({
        strategy: 'predictive',
        seed: config.baseSeed,
        durationSec: config.durationSec,
        arrivalRateLevel,
        collectionIntervalSec: config.collectionIntervalSec,
        greenWaveEnabled: fs.gwOff,
        enableSpillbackProtection: fs.spOff,
        enableCorridorEmergencyPreemption: fs.emOff,
        injectEmergencyAtSec: 12,
      });
      const repOn = evaluateSingleRunPerformance({
        strategy: 'predictive',
        epochRecords: onOut.records,
        liveTelemetry: onOut.liveTelemetry,
        collectionIntervalSec: config.collectionIntervalSec,
        dataOrigin: 'controlled_benchmark',
      });
      const repOff = evaluateSingleRunPerformance({
        strategy: 'predictive',
        epochRecords: offOut.records,
        liveTelemetry: offOut.liveTelemetry,
        collectionIntervalSec: config.collectionIntervalSec,
        dataOrigin: 'controlled_benchmark',
      });
      const sumOn = toSummary(repOn);
      const sumOff = toSummary(repOff);
      featureImpacts.push({
        featureName: fs.featureName,
        label: fs.label,
        available: true,
        unavailableReason: null,
        scenario: config.scenario,
        baseSeed: config.baseSeed,
        durationSec: config.durationSec,
        strategy: 'predictive',
        enabledSummary: sumOn,
        disabledSummary: sumOff,
        deltas: {
          avgWaitDeltaSec: roundTo(sumOn.avgWaitTimeSec - sumOff.avgWaitTimeSec, 1),
          avgQueueDelta: roundTo(sumOn.avgQueueLength - sumOff.avgQueueLength, 1),
          throughputDelta: sumOn.uniqueVehiclesServed - sumOff.uniqueVehiclesServed,
          spillbackDelta: sumOn.spillbackIncidents - sumOff.spillbackIncidents,
        },
      });
    }
  }

  const bestTp = strategyReports
    .slice()
    .sort((a, b) => b.efficiency.uniqueCorridorVehiclesServed - a.efficiency.uniqueCorridorVehiclesServed)[0]?.strategy ?? null;
  const lowWait = strategyReports
    .slice()
    .sort((a, b) => a.efficiency.avgWaitTimeSec - b.efficiency.avgWaitTimeSec)[0]?.strategy ?? null;

  const findRole = (role: string) =>
    representativeIntersections.find((r) => r.roles.includes(role))?.intersectionId ?? null;

  const safetyInvariantVerified =
    strategyReports.every((r) => r.emergency.safetyInvariantViolations === 0) &&
    featureImpacts.every(
      (f) =>
        (f.enabledSummary?.safetyViolations ?? 0) === 0 &&
        (f.disabledSummary?.safetyViolations ?? 0) === 0
    );

  return {
    benchmarkId: `bench-e${simulationEpoch}-${config.scenario}-s${config.baseSeed}-d${config.durationSec}-r${repeatedRuns}`,
    schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
    simulationEpoch,
    generatedAtSimSec,
    authoritativeAuthority: 'analytics_read_only',
    config: { ...config, repeatedRuns },
    strategyReports,
    intersectionReports: representativeIntersections,
    featureImpacts,
    bestThroughputStrategy: bestTp,
    lowestWaitStrategy: lowWait,
    bottleneckIntersectionId: findRole('Primary Bottleneck'),
    highestThroughputIntersectionId: findRole('Highest Throughput'),
    highestWaitIntersectionId: findRole('Highest Avg Wait'),
    mostCongestedIntersectionId: findRole('Most Congested'),
    safetyInvariantVerified,
    methodologyNote:
      repeatedRuns >= 2
        ? `Matched-seed comparison across ${repeatedRuns} seeds per strategy (${config.durationSec}s each, ${config.scenario} scenario). Results reflect configured synthetic arrival streams and keep all signal safety interlocks active.`
        : `Single matched-seed run (seed=${config.baseSeed}, ${config.durationSec}s, ${config.scenario}). Results apply only to this run and must not be generalized as universal superiority.`,
  };
}

/**
 * Manages bounded local performance analytics storage (live observation separated from controlled benchmarks).
 */
export class PerformanceAnalyticsService {
  private epoch: number = 0;
  private benchmarkRuns: BenchmarkSuiteResult[] = [];

  public resetForEpoch(nextEpoch: number): void {
    this.epoch = Math.max(0, nextEpoch);
    this.benchmarkRuns = this.benchmarkRuns.filter((b) => b.simulationEpoch === this.epoch);
  }

  public addBenchmarkResult(result: BenchmarkSuiteResult): void {
    this.benchmarkRuns = [result, ...this.benchmarkRuns.filter((b) => b.benchmarkId !== result.benchmarkId)];
    if (this.benchmarkRuns.length > MAX_BENCHMARK_RUNS) {
      this.benchmarkRuns = this.benchmarkRuns.slice(0, MAX_BENCHMARK_RUNS);
    }
  }

  public getBenchmarkRuns(epoch?: number): BenchmarkSuiteResult[] {
    if (epoch === undefined) return [...this.benchmarkRuns];
    return this.benchmarkRuns.filter((b) => b.simulationEpoch === epoch);
  }

  public buildSnapshot(params: {
    epochRecords: HistoricalRecord[];
    liveTelemetry: LiveCorridorPerformanceTelemetry;
    collectionIntervalSec: number;
  }): PerformanceAnalyticsSnapshot {
    const { epochRecords, liveTelemetry, collectionIntervalSec } = params;
    const intersections = buildIntersectionPerformanceReports({
      records: epochRecords,
      liveTelemetry,
    });

    const liveReport = evaluateSingleRunPerformance({
      strategy: liveTelemetry.globalStrategy,
      epochRecords,
      liveTelemetry,
      collectionIntervalSec,
      dataOrigin: 'historical_observation',
    });

    // Observational strategy slices from Stage 7.3 history cleanly separated from benchmarks
    const strategies: OptimizationStrategy[] = ['fixed', 'webster', 'predictive'];
    const historicalStrategyComparisons: StrategyPerformanceReport[] = strategies.map((strat) => {
      const sRecs = epochRecords.filter((r) => r.optimizationStrategy === strat);
      return evaluateSingleRunPerformance({
        strategy: strat,
        epochRecords: sRecs,
        liveTelemetry,
        collectionIntervalSec,
        dataOrigin: 'historical_observation',
      });
    });

    const findRole = (role: string) =>
      intersections.find((r) => r.roles.includes(role))?.intersectionId ?? null;

    const latestBenchmark = this.benchmarkRuns[0] ?? null;

    return {
      schemaVersion: CORRIDOR_MESSAGE_SCHEMA_VERSION,
      simulationEpoch: this.epoch,
      simulationSecond: liveTelemetry.simulationSecond,
      authoritativeAuthority: 'analytics_read_only',
      source: 'local',
      syncStatus: 'fallback_local',
      lastBackendSyncSimSec: null,
      lastAcceptedRequestId: null,
      staleRejections: 0,
      duplicateRejections: 0,
      liveObservation: {
        efficiency: liveReport.efficiency,
        congestion: liveReport.congestion,
        emergency: liveReport.emergency,
        corridor: liveReport.corridor,
        intersections,
        historicalStrategyComparisons,
        bottleneckIntersectionId: findRole('Primary Bottleneck'),
        highestThroughputIntersectionId: findRole('Highest Throughput'),
        highestWaitIntersectionId: findRole('Highest Avg Wait'),
        mostCongestedIntersectionId: findRole('Most Congested'),
      },
      benchmarkRuns: [...this.benchmarkRuns],
      latestBenchmark,
      lastError: null,
    };
  }
}
