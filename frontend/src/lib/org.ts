import { useEffect, useState } from 'react';
import { DEPARTMENTS, DIVISIONS, UNITS } from '../types';

import { API_URL } from './api';

export interface OrgTree {
  divisions: string[];
  departments: Record<string, string[]>;
  units: Record<string, string[]>;
}

function fallbackTree(): OrgTree {
  return {
    divisions: [...DIVISIONS],
    departments: DEPARTMENTS,
    units: UNITS,
  };
}

export function useOrgTree(): OrgTree {
  const [tree, setTree] = useState<OrgTree>(fallbackTree);

  useEffect(() => {
    let cancelled = false;
    fetch(`${API_URL}/api/org`)
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error('org tree unavailable'))))
      .then((data: { divisions?: { division: string; departments?: { department: string; units?: string[] }[] }[] }) => {
        if (cancelled) return;
        const divisions: string[] = [];
        const departments: Record<string, string[]> = {};
        const units: Record<string, string[]> = {};
        for (const division of data.divisions ?? []) {
          divisions.push(division.division);
          departments[division.division] = (division.departments ?? []).map((item) => item.department);
          for (const item of division.departments ?? []) {
            units[item.department] = item.units ?? [];
          }
        }
        if (divisions.length) setTree({ divisions, departments, units });
      })
      .catch(() => {
        // Keep the static fallback when the API is down.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return tree;
}

export interface JobTitleOption {
  title: string;
  grades: string[];
}

/** Job titles that have an uploaded JD at this exact division / department / unit. */
export function useJobTitles(division: string, department: string, unit: string) {
  const [result, setResult] = useState<{ key: string; titles: JobTitleOption[] }>({ key: '', titles: [] });
  const key = department ? `${division}|${department}|${unit}` : '';

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    const params = new URLSearchParams({ division, department, unit });
    fetch(`${API_URL}/api/org/job-titles?${params}`)
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error('job titles unavailable'))))
      .then((data: { titles?: JobTitleOption[] }) => {
        if (!cancelled) setResult({ key, titles: data.titles ?? [] });
      })
      .catch(() => {
        if (!cancelled) setResult({ key, titles: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [key, division, department, unit]);

  const current = result.key === key;
  return { titles: current ? result.titles : [], loading: !!key && !current };
}
