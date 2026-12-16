import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { NODES, NODE_GROUPS, getNode } from './data/nodes.js';
import {
  GLOBAL_PARAMS,
  DEMAND_ASSUMPTIONS,
  EFFICIENCY_ASSUMPTIONS,
  SUPPLY_ASSUMPTIONS,
  FINANCING_ASSUMPTIONS,
  BUILD_ASSUMPTIONS,
  COST_ASSUMPTIONS,
  SCENARIOS
} from './data/assumptions.js';
import { runSimulation, formatMonth, formatNumber } from './engine/calculations.js';

// Import components
import Header from './components/Header.jsx';
import Sidebar from './components/Sidebar.jsx';
import AssumptionsTab from './components/AssumptionsTab.jsx';
import NodeLibraryTab from './components/NodeLibraryTab.jsx';
import DemandEngineTab from './components/DemandEngineTab.jsx';
import SupplyEngineTab from './components/SupplyEngineTab.jsx';
import MarketClearingTab from './components/MarketClearingTab.jsx';
import AnalysisTab from './components/AnalysisTab.jsx';
import ChartsTab from './components/ChartsTab.jsx';
import ScenarioTab from './components/ScenarioTab.jsx';
import GrowthRatesTab from './components/GrowthRatesTab.jsx';
import PrintoutTab from './components/PrintoutTab.jsx';
import FundingTab from './components/FundingTab.jsx';
import OutputsTab from './components/OutputsTab.jsx';
import SpendTab from './components/SpendTab.jsx';

import './styles/app.css';

const TABS = [
  { id: 'spend', label: 'Spend by Input', icon: '\u2211', description: '$ per input, y/y growth' },
  { id: 'assumptions', label: 'Assumptions', icon: '\u2699', description: 'Inputs & efficiencies' },
  { id: 'nodes', label: 'Node Library', icon: '\u25CE', description: 'Supply chain map' },
  { id: 'demand', label: 'Demand Drivers', icon: '\u2197', description: 'Workload demand' },
  { id: 'supply', label: 'Supply Buildout', icon: '\u25A3', description: 'Capacity growth' },
  { id: 'funding', label: 'Capital & Funding', icon: '$', description: 'Who pays for the build' },
  { id: 'market', label: 'Market Clearing', icon: '\u2696', description: 'Tightness & pricing' },
  { id: 'analysis', label: 'Market Stress', icon: '\u26A0', description: 'Shortages & gluts' },
  { id: 'growth', label: 'YoY Growth', icon: '\u2191', description: 'Demand vs supply' },
  { id: 'charts', label: 'Node Trends', icon: '\u2500', description: 'Detailed charts' },
  { id: 'scenarios', label: 'Scenarios', icon: '\u2630', description: 'Compare cases' },
  { id: 'outputs', label: 'Model Outputs', icon: '\u25A6', description: 'Annual output sheet' },
  { id: 'printout', label: 'Printout', icon: '\u2193', description: 'Snapshot summary' }
];

const cloneFinancing = () => JSON.parse(JSON.stringify(FINANCING_ASSUMPTIONS));
const cloneBuild = () => JSON.parse(JSON.stringify(BUILD_ASSUMPTIONS));
const cloneCosts = () => JSON.parse(JSON.stringify(COST_ASSUMPTIONS));

// Set a value at a nested path (objects and arrays), creating objects as needed
const setAtPath = (root, path, value) => {
  let current = root;
  for (let i = 0; i < path.length - 1; i++) {
    if (current[path[i]] === undefined) current[path[i]] = {};
    current = current[path[i]];
  }
  current[path[path.length - 1]] = value;
};

function App() {
  // State
  const [activeTab, setActiveTab] = useState('spend');
  const [selectedScenario, setSelectedScenario] = useState('base');
  const [selectedNode, setSelectedNode] = useState('gpu_datacenter');
  const [isSimulating, setIsSimulating] = useState(false);
  const [simulationResults, setSimulationResults] = useState(null);
  const [simulationError, setSimulationError] = useState(null);

  // Custom assumptions (start with defaults)
  const [customAssumptions, setCustomAssumptions] = useState({
    demand: JSON.parse(JSON.stringify(DEMAND_ASSUMPTIONS)),
    efficiency: JSON.parse(JSON.stringify(EFFICIENCY_ASSUMPTIONS)),
    supply: JSON.parse(JSON.stringify(SUPPLY_ASSUMPTIONS)),
    financing: cloneFinancing(),
    build: cloneBuild(),
    costs: cloneCosts()
  });

  // Run simulation when assumptions or scenario change
  const runSim = useCallback(() => {
    setIsSimulating(true);
    setSimulationError(null);

    if (import.meta.env.DEV && window.location.search.includes('forceSimError')) {
      setSimulationResults(null);
      setSimulationError('Forced simulation error (dev preview).');
      setIsSimulating(false);
      return;
    }

    // Small delay to allow UI to update
    setTimeout(() => {
      try {
        const scenarioOverrides = SCENARIOS[selectedScenario]?.overrides || {};
        const results = runSimulation(customAssumptions, scenarioOverrides);
        setSimulationResults(results);
      } catch (error) {
        console.error('Simulation error:', error);
        setSimulationResults(null);
        setSimulationError(error instanceof Error ? error.message : 'Unknown simulation error.');
      } finally {
        setIsSimulating(false);
      }
    }, 50);
  }, [customAssumptions, selectedScenario]);

  // Run simulation on mount, and re-run whenever assumptions or scenario change.
  // runSim is memoised on [customAssumptions, selectedScenario], so a new
  // reference is created whenever either dependency changes, which triggers this effect.
  useEffect(() => {
    runSim();
  }, [runSim]);

  // Handle assumption changes
  const handleAssumptionChange = useCallback((category, blockKey, path, value) => {
    setCustomAssumptions(prev => {
      const updated = JSON.parse(JSON.stringify(prev));

      // Navigate to the correct nested location and update
      let current = updated[category][blockKey];
      for (let i = 0; i < path.length - 1; i++) {
        current = current[path[i]];
      }
      const lastKey = path[path.length - 1];

      if (typeof current[lastKey] === 'object' && current[lastKey].value !== undefined) {
        current[lastKey].value = value;
      } else {
        current[lastKey] = value;
      }

      return updated;
    });
  }, []);

  // Financing edits: path is an array into the financing object, e.g.
  // ['scalars', 'cashTaxRate'], ['tiers', 1, 'debt'], ['paths', 'utilization', '2027']
  const handleFinancingChange = useCallback((path, value) => {
    setCustomAssumptions(prev => {
      const updated = JSON.parse(JSON.stringify(prev));
      let current = updated.financing;
      for (let i = 0; i < path.length - 1; i++) {
        if (current[path[i]] === undefined) current[path[i]] = {};
        current = current[path[i]];
      }
      current[path[path.length - 1]] = value;
      return updated;
    });
  }, []);

  const handleResetFinancing = useCallback(() => {
    setCustomAssumptions(prev => ({ ...prev, financing: cloneFinancing() }));
  }, []);

  // Build pipeline / procurement / demand-response edits: path into `build`
  const handleBuildChange = useCallback((path, value) => {
    setCustomAssumptions(prev => {
      const updated = JSON.parse(JSON.stringify(prev));
      setAtPath(updated.build, path, value);
      return updated;
    });
  }, []);

  // Unit-cost edits: input id + path within that input (e.g. ['change', 'year2'])
  const handleCostChange = useCallback((inputId, path, value) => {
    setCustomAssumptions(prev => {
      const updated = JSON.parse(JSON.stringify(prev));
      const input = updated.costs.inputs.find((i) => i.id === inputId);
      if (input) setAtPath(input, path, value);
      return updated;
    });
  }, []);

  const handleResetBuild = useCallback(() => {
    setCustomAssumptions(prev => ({ ...prev, build: cloneBuild() }));
  }, []);
  const handleResetCosts = useCallback(() => {
    setCustomAssumptions(prev => ({ ...prev, costs: cloneCosts() }));
  }, []);

  // Render active tab content
  const renderTabContent = () => {
    if (simulationError && !isSimulating) {
      return (
        <div className="loading-state">
          <div className="spinner" />
          <p>Simulation failed to run.</p>
          <p className="text-muted">{simulationError}</p>
        </div>
      );
    }

    if (!simulationResults) {
      return (
        <div className="loading-state">
          <div className="spinner" />
          <p>Running initial simulation...</p>
        </div>
      );
    }

    switch (activeTab) {
      case 'spend':
        return (
          <SpendTab
            results={simulationResults}
            costs={customAssumptions.costs}
            onCostChange={handleCostChange}
            onResetCosts={handleResetCosts}
            build={customAssumptions.build}
            onBuildChange={handleBuildChange}
            onResetBuild={handleResetBuild}
            scenario={SCENARIOS[selectedScenario]}
          />
        );

      case 'assumptions':
        return (
          <AssumptionsTab
            onBuildChange={handleBuildChange}
            gapOverride={SCENARIOS[selectedScenario]?.overrides?.calibration?.targetRatio}
            assumptions={customAssumptions}
            onAssumptionChange={handleAssumptionChange}
            onRunSimulation={runSim}
            isSimulating={isSimulating}
            results={simulationResults}
          />
        );

      case 'nodes':
        return (
          <NodeLibraryTab
            nodes={NODES}
            groups={NODE_GROUPS}
            selectedNode={selectedNode}
            onSelectNode={setSelectedNode}
          />
        );

      case 'demand':
        return (
          <DemandEngineTab
            results={simulationResults}
            assumptions={customAssumptions}
          />
        );

      case 'supply':
        return (
          <SupplyEngineTab
            results={simulationResults}
            selectedNode={selectedNode}
            onSelectNode={setSelectedNode}
          />
        );

      case 'market':
        return (
          <MarketClearingTab
            results={simulationResults}
            selectedNode={selectedNode}
            onSelectNode={setSelectedNode}
          />
        );

      case 'analysis':
        return (
          <AnalysisTab
            results={simulationResults}
            onSelectNode={(nodeId) => {
              setSelectedNode(nodeId);
              setActiveTab('charts');
            }}
          />
        );

      case 'charts':
        return (
          <ChartsTab
            results={simulationResults}
            selectedNode={selectedNode}
            onSelectNode={setSelectedNode}
            scenario={selectedScenario}
          />
        );

      case 'growth':
        return (
          <GrowthRatesTab
            results={simulationResults}
            onSelectNode={(nodeId) => {
              setSelectedNode(nodeId);
              setActiveTab('charts');
            }}
          />
        );

      case 'scenarios':
        return (
          <ScenarioTab
            scenarios={SCENARIOS}
            selectedScenario={selectedScenario}
            onSelectScenario={setSelectedScenario}
            results={simulationResults}
            assumptions={customAssumptions}
          />
        );
      case 'funding':
        return (
          <FundingTab
            results={simulationResults}
            financing={customAssumptions.financing}
            onFinancingChange={handleFinancingChange}
            onResetFinancing={handleResetFinancing}
          />
        );

      case 'outputs':
        return (
          <OutputsTab
            results={simulationResults}
            scenario={SCENARIOS[selectedScenario]}
          />
        );

      case 'printout':
        return (
          <PrintoutTab
            results={simulationResults}
            scenario={SCENARIOS[selectedScenario]}
          />
        );

      default:
        return <div>Select a tab</div>;
    }
  };

  // Summary stats for header
  const summaryStats = useMemo(() => {
    if (!simulationResults) return null;

    const shortages = simulationResults.summary.shortages.length;
    const gluts = simulationResults.summary.gluts.length;

    // Get current month data (month 12 = 1 year out)
    const currentMonth = 12;
    const gpuData = simulationResults.nodes.gpu_datacenter;
    const hbmData = simulationResults.nodes.hbm_stacks;
    const cowosData = simulationResults.nodes.cowos_capacity;

    return {
      shortages,
      gluts,
      bindingConstraint: (simulationResults.summary.primaryConstraint || '-').replace(/^Components: /, ''),
      gpuTightness: gpuData?.tightness[currentMonth]?.toFixed(2) || '-',
      hbmTightness: hbmData?.tightness[currentMonth]?.toFixed(2) || '-',
      cowosTightness: cowosData?.tightness[currentMonth]?.toFixed(2) || '-'
    };
  }, [simulationResults]);

  return (
    <div className="app">
      <Header
        stats={summaryStats}
        scenario={SCENARIOS[selectedScenario]}
        isSimulating={isSimulating}
      />

      <div className="app-layout">
        <Sidebar
          tabs={TABS}
          activeTab={activeTab}
          onTabChange={setActiveTab}
        />

        <main className="main-content">
          {isSimulating && (
            <div className="simulation-overlay">
              <div className="spinner" />
              <span>Simulating...</span>
            </div>
          )}

          <div className="tab-content fade-in">
            {renderTabContent()}
          </div>
        </main>
      </div>

      <nav className="mobile-tab-bar">
        {TABS.map(tab => (
          <button
            key={tab.id}
            className={`mobile-tab-item ${activeTab === tab.id ? 'active' : ''}`}
            onClick={() => setActiveTab(tab.id)}
          >
            <span className="mobile-tab-icon">{tab.icon}</span>
            <span className="mobile-tab-label">{tab.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}

export default App;
