'use client';

import { useMemo, useEffect, useState, useCallback } from 'react';
import { create } from 'zustand';
import { devtools, persist } from 'zustand/middleware';
import { immer } from 'zustand/middleware/immer';
import useSWR, { mutate } from 'swr';
import type { Id } from '@/convex/_generated/dataModel';
import type { SimulationResult as ConvexSimulationResult } from '@/convex/validators/simulation_result_validator';

import type { SimulatorInputs } from '@/lib/schemas/inputs/simulator-schema';
import { FinancialSimulationEngine, type SimulationResult } from '@/lib/calc/simulation-engine';
import type { MultiSimulationAnalysis } from '@/lib/calc/data-analyzers/multi-simulation-analyzer';
import { FixedReturnsProvider } from '@/lib/calc/returns-providers/fixed-returns-provider';
import { StochasticReturnsProvider } from '@/lib/calc/returns-providers/stochastic-returns-provider';
import { LcgHistoricalBacktestReturnsProvider } from '@/lib/calc/returns-providers/lcg-historical-backtest-returns-provider';
import { KeyMetricsExtractor } from '@/lib/calc/data-extractors/key-metrics-extractor';
import { ChartDataExtractor } from '@/lib/calc/data-extractors/chart-data-extractor';
import { TableDataExtractor } from '@/lib/calc/data-extractors/table-data-extractor';
import { createWorkerPool } from '@/lib/workers/simulation-worker-api';
import { getMergeWorker } from '@/lib/workers/merge-worker-api';
import type {
  SingleSimulationNetWorthTableRow,
  SingleSimulationCashFlowTableRow,
  SingleSimulationReturnsTableRow,
  SingleSimulationTaxesTableRow,
  SingleSimulationContributionsTableRow,
  SingleSimulationWithdrawalsTableRow,
} from '@/lib/schemas/tables/single-simulation-table-schema';
import type { MultiSimulationTableRow, YearlyAggregateTableRow } from '@/lib/schemas/tables/multi-simulation-table-schema';
import type { KeyMetrics } from '@/lib/types/key-metrics';
import type {
  SingleSimulationNetWorthChartDataPoint,
  SingleSimulationCashFlowChartDataPoint,
  SingleSimulationTaxesChartDataPoint,
  SingleSimulationReturnsChartDataPoint,
  SingleSimulationContributionsChartDataPoint,
  SingleSimulationWithdrawalsChartDataPoint,
  MultiSimulationChartData,
} from '@/lib/types/chart-data-points';
import { SingleSimulationCategory, MultiSimulationCategory } from '@/lib/types/simulation-category';
import type {
  NetWorthDataView,
  CashFlowDataView,
  TaxesDataView,
  ReturnsDataView,
  ContributionsDataView,
  WithdrawalsDataView,
} from '@/lib/types/chart-data-views';
import { useSelectedPlanId } from '@/hooks/use-selected-plan-id';
import { usePrevious } from '@/hooks/use-previous';

// ================================
// STATE INTERFACE & DEFAULT STATE
// ================================

export const simulationModes = [
  'fixedReturns',
  'stochasticReturns',
  'historicalReturns',
  'monteCarloStochasticReturns',
  'monteCarloHistoricalReturns',
] as const;

export type SimulationMode = (typeof simulationModes)[number];

export type MonteCarloSortMode =
  | 'finalPortfolioValue'
  | 'retirementAge'
  | 'bankruptcyAge'
  | 'meanStockReturn'
  | 'earlyRetirementStockReturn';

export type QuickSelectPercentile = 'p10' | 'p25' | 'p50' | 'p75' | 'p90' | null;
export type SimulationStatus = 'none' | 'loading';
export type ChartTimeFrame = 'tenYears' | 'twentyYears' | 'thirtyYears' | 'fullPlan';

interface DataViews {
  netWorth: { dataView: NetWorthDataView; customDataID: string };
  cashFlow: { dataView: CashFlowDataView; customDataID: string };
  taxes: { dataView: TaxesDataView };
  returns: { dataView: ReturnsDataView; customDataID: string };
  contributions: { dataView: ContributionsDataView; customDataID: string };
  withdrawals: { dataView: WithdrawalsDataView; customDataID: string };
}

export type DataViewCategory = keyof DataViews;

interface SimulatorState {
  numbers: {
    hasOpenedTaxSettings: Record<Id<'plans'>, boolean>;
  };
  results: {
    quickSelectPercentile: QuickSelectPercentile;
    selectedSeedFromTable: number | null;
    selectedSeedFromQuickPercentile: number | null;
    simulationStatus: SimulationStatus;
    singleSimulationCategory: SingleSimulationCategory;
    multiSimulationCategory: MultiSimulationCategory;
    monteCarloSortMode: MonteCarloSortMode;
    chartTimeFrameToShow: ChartTimeFrame;
    monteCarloTimeFrameToShow: ChartTimeFrame;
    cachedKeyMetrics: KeyMetrics | null;
    cachedSimulationResult: ConvexSimulationResult | null;
    dataViews: DataViews;
  };

  preferences: {
    showReferenceLines: boolean;
    sidebarCollapsed: boolean;
    sidebarAnimating: boolean;
  };

  chat: {
    selectedConversationId: Record<string, Id<'conversations'>>;
    includeSimData: boolean;
  };

  insights: {
    selectedPlan: { id: Id<'plans'>; name: string; keyMetrics: KeyMetrics; simulationResult: SimulationResult } | undefined;
  };

  nux: {
    showAIChatPulse: boolean;
  };

  actions: {
    /* Numbers */
    updateHasOpenedTaxSettings: (planId: Id<'plans'>, value: boolean) => void;

    /* Results */
    updateQuickSelectPercentile: (percentile: QuickSelectPercentile) => void;
    updateSelectedSeedFromTable: (seed: number | null) => void;
    updateSelectedSeedFromQuickPercentile: (seed: number | null) => void;
    updateSimulationStatus: (status: SimulationStatus) => void;
    updateSingleSimulationCategory: (category: SingleSimulationCategory) => void;
    updateMultiSimulationCategory: (category: MultiSimulationCategory) => void;
    updateMonteCarloSortMode: (value: MonteCarloSortMode) => void;
    updateChartTimeFrameToShow: (value: ChartTimeFrame) => void;
    updateMonteCarloTimeFrameToShow: (value: ChartTimeFrame) => void;
    updateCachedKeyMetrics: (metrics: KeyMetrics | null) => void;
    updateCachedSimulationResult: (result: ConvexSimulationResult | null) => void;
    updateDataView: <K extends DataViewCategory>(category: K, update: Partial<DataViews[K]>) => void;

    /* Preferences */
    updateShowReferenceLines: (value: boolean) => void;
    updateSidebarCollapsed: (value: boolean) => void;
    updateSidebarAnimating: (value: boolean) => void;

    /* Chat */
    updateSelectedConversationId: (planId: Id<'plans'>, id: Id<'conversations'>) => void;
    clearSelectedConversationId: (planId: Id<'plans'>) => void;
    updateIncludeSimData: (value: boolean) => void;

    /* Insights */
    updateInsightsSelectedPlan: (
      plan: { id: Id<'plans'>; name: string; keyMetrics: KeyMetrics; simulationResult: SimulationResult } | undefined
    ) => void;

    /* NUX */
    updateShowAIChatPulse: (value: boolean) => void;
  };
}

export const defaultState: Omit<SimulatorState, 'actions'> = {
  numbers: {
    hasOpenedTaxSettings: {},
  },
  results: {
    quickSelectPercentile: 'p50',
    selectedSeedFromTable: null,
    selectedSeedFromQuickPercentile: null,
    simulationStatus: 'none',
    singleSimulationCategory: SingleSimulationCategory.NetWorth,
    multiSimulationCategory: MultiSimulationCategory.Portfolio,
    monteCarloSortMode: 'finalPortfolioValue',
    chartTimeFrameToShow: 'twentyYears',
    monteCarloTimeFrameToShow: 'fullPlan',
    cachedKeyMetrics: null,
    cachedSimulationResult: null,
    dataViews: {
      netWorth: { dataView: 'taxCategory', customDataID: '' },
      cashFlow: { dataView: 'surplusDeficit', customDataID: '' },
      taxes: { dataView: 'annualAmounts' },
      returns: { dataView: 'rates', customDataID: '' },
      contributions: { dataView: 'taxCategory', customDataID: '' },
      withdrawals: { dataView: 'taxCategory', customDataID: '' },
    },
  },
  preferences: {
    showReferenceLines: true,
    sidebarCollapsed: false,
    sidebarAnimating: false,
  },
  chat: {
    selectedConversationId: {},
    includeSimData: true,
  },
  insights: {
    selectedPlan: undefined,
  },
  nux: {
    showAIChatPulse: true,
  },
};

// ================================
// STORE CREATION
// ================================

export const useSimulatorStore = create<SimulatorState>()(
  devtools(
    persist(
      immer((set, get) => ({
        ...defaultState,
        actions: {
          updateHasOpenedTaxSettings: (planId, value) =>
            set((state) => {
              state.numbers.hasOpenedTaxSettings[planId] = value;
            }),
          updateQuickSelectPercentile: (percentile) =>
            set((state) => {
              state.results.quickSelectPercentile = percentile;
            }),
          updateSelectedSeedFromTable: (seed) =>
            set((state) => {
              state.results.selectedSeedFromTable = seed;
            }),
          updateSelectedSeedFromQuickPercentile: (seed) =>
            set((state) => {
              state.results.selectedSeedFromQuickPercentile = seed;
            }),
          updateSimulationStatus: (status) =>
            set((state) => {
              state.results.simulationStatus = status;
            }),
          updateSingleSimulationCategory: (category) =>
            set((state) => {
              state.results.singleSimulationCategory = category;
            }),
          updateMultiSimulationCategory: (category) =>
            set((state) => {
              state.results.multiSimulationCategory = category;
            }),
          updateMonteCarloSortMode: (value) =>
            set((state) => {
              state.results.monteCarloSortMode = value;
            }),
          updateChartTimeFrameToShow: (value) =>
            set((state) => {
              state.results.chartTimeFrameToShow = value;
            }),
          updateMonteCarloTimeFrameToShow: (value) =>
            set((state) => {
              state.results.monteCarloTimeFrameToShow = value;
            }),
          updateCachedKeyMetrics: (metrics) =>
            set((state) => {
              state.results.cachedKeyMetrics = metrics;
            }),
          updateCachedSimulationResult: (result) =>
            set((state) => {
              state.results.cachedSimulationResult = result;
            }),
          updateDataView: (category, update) =>
            set((state) => {
              Object.assign(state.results.dataViews[category], update);
            }),
          updateShowReferenceLines: (value) =>
            set((state) => {
              state.preferences.showReferenceLines = value;
            }),
          updateSidebarCollapsed: (value) =>
            set((state) => {
              state.preferences.sidebarCollapsed = value;
            }),
          updateSidebarAnimating: (value) =>
            set((state) => {
              state.preferences.sidebarAnimating = value;
            }),
          updateSelectedConversationId: (planId, id) =>
            set((state) => {
              state.chat.selectedConversationId[planId] = id;
            }),
          clearSelectedConversationId: (planId) =>
            set((state) => {
              delete state.chat.selectedConversationId[planId];
            }),
          updateIncludeSimData: (value) =>
            set((state) => {
              state.chat.includeSimData = value;
            }),
          updateInsightsSelectedPlan: (plan) =>
            set((state) => {
              state.insights.selectedPlan = plan;
            }),
          updateShowAIChatPulse: (value) =>
            set((state) => {
              state.nux.showAIChatPulse = value;
            }),
        },
      })),
      {
        name: 'quick-plan-storage',
        version: 14,
        migrate: () => ({ ...defaultState }),
        partialize: (state) => {
          const baseResult = { preferences: state.preferences, nux: state.nux };

          return baseResult;
        },
      }
    ),
    {
      name: 'Simulator Store',
      anonymousActionType: 'simulator/action',
    }
  )
);

// ================================
// DATA SELECTORS
// ================================

/**
 * Data selectors (stable references)
 * These hooks provide direct access to specific sections of the form data
 */
export const useHasOpenedTaxSettings = (planId: Id<'plans'>) =>
  useSimulatorStore((state) => state.numbers.hasOpenedTaxSettings[planId] ?? false);
export const useQuickSelectPercentile = () => useSimulatorStore((state) => state.results.quickSelectPercentile);
export const useSelectedSeedFromTable = () => useSimulatorStore((state) => state.results.selectedSeedFromTable);
export const useSelectedSeedFromQuickPercentile = () => useSimulatorStore((state) => state.results.selectedSeedFromQuickPercentile);
export const useSimulationStatus = () => useSimulatorStore((state) => state.results.simulationStatus);
export const useSingleSimulationCategory = () => useSimulatorStore((state) => state.results.singleSimulationCategory);
export const useMultiSimulationCategory = () => useSimulatorStore((state) => state.results.multiSimulationCategory);
export const useMonteCarloSortMode = () => useSimulatorStore((state) => state.results.monteCarloSortMode);
export const useChartTimeFrameToShow = () => useSimulatorStore((state) => state.results.chartTimeFrameToShow);
export const useMonteCarloTimeFrameToShow = () => useSimulatorStore((state) => state.results.monteCarloTimeFrameToShow);
export const useCachedKeyMetrics = () => useSimulatorStore((state) => state.results.cachedKeyMetrics);
export const useCachedSimulationResult = () => useSimulatorStore((state) => state.results.cachedSimulationResult);
export const useSelectedConversationId = (planId: Id<'plans'>) => useSimulatorStore((state) => state.chat.selectedConversationId[planId]);
export const useIncludeSimData = () => useSimulatorStore((state) => state.chat.includeSimData);
export const useInsightsSelectedPlan = () => useSimulatorStore((state) => state.insights.selectedPlan);
export const useShowAIChatPulse = () => useSimulatorStore((state) => state.nux.showAIChatPulse);
export const useDataView = <K extends DataViewCategory>(category: K) => useSimulatorStore((state) => state.results.dataViews[category]);

/**
 * Action selectors
 * These hooks provide access to update functions with built-in validation
 */
export const useUpdateHasOpenedTaxSettings = () => useSimulatorStore((state) => state.actions.updateHasOpenedTaxSettings);
export const useUpdateQuickSelectPercentile = () => useSimulatorStore((state) => state.actions.updateQuickSelectPercentile);
export const useUpdateSelectedSeedFromTable = () => useSimulatorStore((state) => state.actions.updateSelectedSeedFromTable);
export const useUpdateSelectedSeedFromQuickPercentile = () =>
  useSimulatorStore((state) => state.actions.updateSelectedSeedFromQuickPercentile);
export const useUpdateSimulationStatus = () => useSimulatorStore((state) => state.actions.updateSimulationStatus);
export const useUpdateSingleSimulationCategory = () => useSimulatorStore((state) => state.actions.updateSingleSimulationCategory);
export const useUpdateMultiSimulationCategory = () => useSimulatorStore((state) => state.actions.updateMultiSimulationCategory);
export const useUpdateShowReferenceLines = () => useSimulatorStore((state) => state.actions.updateShowReferenceLines);
export const useUpdateSidebarCollapsed = () => useSimulatorStore((state) => state.actions.updateSidebarCollapsed);
export const useUpdateSidebarAnimating = () => useSimulatorStore((state) => state.actions.updateSidebarAnimating);
export const useUpdateMonteCarloSortMode = () => useSimulatorStore((state) => state.actions.updateMonteCarloSortMode);
export const useUpdateChartTimeFrameToShow = () => useSimulatorStore((state) => state.actions.updateChartTimeFrameToShow);
export const useUpdateMonteCarloTimeFrameToShow = () => useSimulatorStore((state) => state.actions.updateMonteCarloTimeFrameToShow);
export const useUpdateCachedKeyMetrics = () => useSimulatorStore((state) => state.actions.updateCachedKeyMetrics);
export const useUpdateCachedSimulationResult = () => useSimulatorStore((state) => state.actions.updateCachedSimulationResult);
export const useUpdateSelectedConversationId = () => useSimulatorStore((state) => state.actions.updateSelectedConversationId);
export const useClearSelectedConversationId = () => useSimulatorStore((state) => state.actions.clearSelectedConversationId);
export const useUpdateIncludeSimData = () => useSimulatorStore((state) => state.actions.updateIncludeSimData);
export const useUpdateInsightsSelectedPlan = () => useSimulatorStore((state) => state.actions.updateInsightsSelectedPlan);
export const useUpdateShowAIChatPulse = () => useSimulatorStore((state) => state.actions.updateShowAIChatPulse);
export const useUpdateDataView = () => useSimulatorStore((state) => state.actions.updateDataView);

/**
 * Preferences selectors
 * These hooks manage user preferences and settings
 */
export const useShowReferenceLines = () => useSimulatorStore((state) => state.preferences.showReferenceLines);
export const useSidebarCollapsed = () => useSimulatorStore((state) => state.preferences.sidebarCollapsed);
export const useSidebarAnimating = () => useSimulatorStore((state) => state.preferences.sidebarAnimating);

/**
 * Simulation & Analysis Hooks
 * These hooks provide access to simulation and analysis functions
 */
export const useSimulationResult = (
  inputs: SimulatorInputs,
  simulationMode: 'fixedReturns' | 'stochasticReturns' | 'historicalReturns',
  seedOverride?: number | null
): SimulationResult | null => {
  const hasSeedOverride = seedOverride !== undefined && seedOverride !== null;

  const settingsSeed = inputs.simulationSettings.simulationSeed;
  const seed = hasSeedOverride ? seedOverride : settingsSeed;

  let startYearOverride = inputs.simulationSettings.historicalStartYearOverride;
  startYearOverride = !hasSeedOverride ? startYearOverride : undefined;

  let retirementStartYearOverride = inputs.simulationSettings.historicalRetirementStartYearOverride;
  retirementStartYearOverride = !hasSeedOverride ? retirementStartYearOverride : undefined;

  return useMemo(() => {
    const timeline = inputs.timeline;
    if (!timeline) return null;

    const engine = new FinancialSimulationEngine(inputs);
    switch (simulationMode) {
      case 'fixedReturns': {
        const returnsProvider = new FixedReturnsProvider(inputs);
        return engine.runSimulation(returnsProvider, timeline);
      }
      case 'stochasticReturns': {
        const returnsProvider = new StochasticReturnsProvider(inputs, seed);
        return engine.runSimulation(returnsProvider, timeline);
      }
      case 'historicalReturns': {
        const returnsProvider = new LcgHistoricalBacktestReturnsProvider(seed, startYearOverride, retirementStartYearOverride);
        const res = engine.runSimulation(returnsProvider, timeline);
        const historicalRanges = returnsProvider.getHistoricalRanges();
        return {
          ...res,
          context: {
            ...res.context,
            historicalRanges,
          },
        };
      }
    }
  }, [inputs, seed, simulationMode, startYearOverride, retirementStartYearOverride]);
};

export const useMultiSimulationResult = (
  inputs: SimulatorInputs,
  simulationMode: 'monteCarloStochasticReturns' | 'monteCarloHistoricalReturns'
): {
  analysis: MultiSimulationAnalysis | undefined;
  tableData: MultiSimulationTableRow[] | undefined;
  yearlyTableData: YearlyAggregateTableRow[] | undefined;
  chartData: MultiSimulationChartData | undefined;
  keyMetrics: KeyMetrics | undefined;
  isLoadingOrValidating: boolean;
  completedSimulations: number;
  error: unknown;
  retry: () => void;
} => {
  const planId = useSelectedPlanId();
  const simulationSeed = inputs.simulationSettings.simulationSeed;
  const mergeWorker = getMergeWorker();

  const [completedSimulations, setCompletedSimulations] = useState(0);
  const onProgress = useCallback(() => setCompletedSimulations((prev) => prev + 1), []);

  // Results depend on every input, not just the seed: key on their content so edits rerun the simulations.
  // The seed is part of inputs (simulationSettings), so it doesn't need a separate key entry.
  const inputsKey = useMemo(() => JSON.stringify(inputs), [inputs]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCompletedSimulations(0);
  }, [planId, inputsKey, simulationMode]);

  const swrOptions = { revalidateOnFocus: false, revalidateIfStale: false, revalidateOnReconnect: false };

  const swrKey = ['simulationHandle', planId, inputsKey, simulationMode];
  const {
    data: handleData,
    error: handleError,
    isLoading,
    isValidating,
    mutate: revalidateHandle,
  } = useSWR(
    swrKey,
    async () => {
      await Promise.all([mutate(() => true, undefined, { revalidate: false }), mergeWorker.reset()]);

      // Creating a pool cancels any in-flight run, whose fetcher then rejects instead of caching a dead handle.
      // Warm workers from the previous run are reused when available.
      const pool = await createWorkerPool(onProgress);

      const chunks: number[] = [];
      for (let i = 0; i < 500; i += 10) {
        chunks.push(Math.min(10, 500 - i));
      }

      let chunkIndex = 0;
      const getNextChunk = () => {
        if (chunkIndex >= chunks.length) return null;
        return { size: chunks[chunkIndex], seed: simulationSeed + chunkIndex * 9973, index: chunkIndex++ };
      };

      try {
        await Promise.all(
          pool.apis.map(async (worker) => {
            let chunk;
            while ((chunk = getNextChunk())) {
              await pool.run(worker.runSimulation(inputs, chunk.seed, chunk.size, simulationMode));
            }
            await pool.run(worker.flush());
          })
        );

        const result = await pool.run(mergeWorker.getMergedResult(pool.runId));
        pool.release({ reuse: true });
        return result;
      } finally {
        pool.release();
      }
    },
    // Never auto-retry: a retry would rerun all simulations, so failures surface with a manual retry instead.
    // No dedupe window: each fetcher clears all SWR data, so revisiting a key just after its run finished would
    // otherwise join that finished request, whose result SWR discards, leaving no data and no refetch.
    { ...swrOptions, shouldRetryOnError: false, dedupingInterval: 0 }
  );

  const retry = useCallback(() => {
    setCompletedSimulations(0);
    void revalidateHandle();
  }, [revalidateHandle]);

  const handle = handleData?.handle;
  const prevHandle = usePrevious(handle);

  const sortMode = useMonteCarloSortMode();
  const { data: { analysis, tableData, yearlyTableData, chartData, keyMetrics } = {} } = useSWR(
    handle ? ['derived', handle, sortMode] : null,
    () => mergeWorker.getDerivedMultiSimulationData(handle!, sortMode),
    { ...swrOptions, keepPreviousData: prevHandle.current === handle }
  );

  const quickSelectPercentile = useQuickSelectPercentile();
  const updateSelectedSeedFromPercentile = useUpdateSelectedSeedFromQuickPercentile();
  useEffect(() => {
    const seed = quickSelectPercentile !== null ? (analysis?.results[quickSelectPercentile].seed ?? null) : null;
    updateSelectedSeedFromPercentile(seed);
  }, [analysis?.results, quickSelectPercentile, updateSelectedSeedFromPercentile]);

  const updateSimulationStatus = useUpdateSimulationStatus();
  useEffect(() => {
    updateSimulationStatus(isLoading || isValidating ? 'loading' : 'none');
  }, [isLoading, isValidating, updateSimulationStatus]);

  return {
    analysis,
    tableData,
    yearlyTableData,
    chartData,
    keyMetrics,
    isLoadingOrValidating: isLoading || isValidating,
    completedSimulations,
    error: handleError,
    retry,
  };
};

export const useKeyMetrics = (simulationResult: SimulationResult | null | undefined): KeyMetrics | null => {
  return useMemo(() => {
    if (!simulationResult) return null;
    return KeyMetricsExtractor.extractSingleSimulationMetrics(simulationResult);
  }, [simulationResult]);
};

/**
 * Single Simulation Chart Hooks
 * These hooks provide access to single simulation chart data
 */
export const useSingleSimulationNetWorthChartData = (simulation: SimulationResult): SingleSimulationNetWorthChartDataPoint[] => {
  return useMemo(() => {
    return ChartDataExtractor.extractSingleSimulationNetWorthData(simulation);
  }, [simulation]);
};

export const useSingleSimulationCashFlowChartData = (simulation: SimulationResult): SingleSimulationCashFlowChartDataPoint[] => {
  return useMemo(() => {
    return ChartDataExtractor.extractSingleSimulationCashFlowData(simulation);
  }, [simulation]);
};

export const useSingleSimulationTaxesChartData = (simulation: SimulationResult): SingleSimulationTaxesChartDataPoint[] => {
  return useMemo(() => {
    return ChartDataExtractor.extractSingleSimulationTaxesData(simulation);
  }, [simulation]);
};

export const useSingleSimulationReturnsChartData = (simulation: SimulationResult): SingleSimulationReturnsChartDataPoint[] => {
  return useMemo(() => {
    return ChartDataExtractor.extractSingleSimulationReturnsData(simulation);
  }, [simulation]);
};

export const useSingleSimulationContributionsChartData = (simulation: SimulationResult): SingleSimulationContributionsChartDataPoint[] => {
  return useMemo(() => {
    return ChartDataExtractor.extractSingleSimulationContributionsData(simulation);
  }, [simulation]);
};

export const useSingleSimulationWithdrawalsChartData = (simulation: SimulationResult): SingleSimulationWithdrawalsChartDataPoint[] => {
  return useMemo(() => {
    return ChartDataExtractor.extractSingleSimulationWithdrawalsData(simulation);
  }, [simulation]);
};

/**
 * Table Hooks
 * These hooks provide access to simulation table data
 */
export const useSingleSimulationNetWorthTableData = (simulation: SimulationResult): SingleSimulationNetWorthTableRow[] => {
  return useMemo(() => {
    return TableDataExtractor.extractSingleSimulationNetWorthData(simulation);
  }, [simulation]);
};

export const useSingleSimulationCashFlowTableData = (simulation: SimulationResult): SingleSimulationCashFlowTableRow[] => {
  return useMemo(() => {
    return TableDataExtractor.extractSingleSimulationCashFlowData(simulation);
  }, [simulation]);
};

export const useSingleSimulationReturnsTableData = (simulation: SimulationResult): SingleSimulationReturnsTableRow[] => {
  return useMemo(() => {
    return TableDataExtractor.extractSingleSimulationReturnsData(simulation);
  }, [simulation]);
};

export const useSingleSimulationTaxesTableData = (simulation: SimulationResult): SingleSimulationTaxesTableRow[] => {
  return useMemo(() => {
    return TableDataExtractor.extractSingleSimulationTaxesData(simulation);
  }, [simulation]);
};

export const useSingleSimulationContributionsTableData = (simulation: SimulationResult): SingleSimulationContributionsTableRow[] => {
  return useMemo(() => {
    return TableDataExtractor.extractSingleSimulationContributionsData(simulation);
  }, [simulation]);
};

export const useSingleSimulationWithdrawalsTableData = (simulation: SimulationResult): SingleSimulationWithdrawalsTableRow[] => {
  return useMemo(() => {
    return TableDataExtractor.extractSingleSimulationWithdrawalsData(simulation);
  }, [simulation]);
};

/**
 * Validation Helpers
 */
export const getIsCalculationReady = (inputs: SimulatorInputs | null) => {
  if (!inputs) return { timelineIsReady: false, accountsAreReady: false, incomesAreReady: false, expensesAreReady: false };

  const { timeline, accounts, incomes, expenses } = inputs;

  return {
    timelineIsReady: timeline !== null,
    accountsAreReady: Object.keys(accounts).length > 0,
    incomesAreReady: Object.keys(incomes).length > 0,
    expensesAreReady: Object.keys(expenses).length > 0,
  };
};
