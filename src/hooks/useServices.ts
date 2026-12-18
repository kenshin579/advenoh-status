'use client';

import { useEffect, useState, useMemo } from 'react';
import { createClient } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/fetchAllRows';
import type { Service, ServiceWithStatus, DailyStatusSummary, StatusType } from '@/types';

interface ServiceWithLatestLog extends Service {
  service_status_logs: { status: StatusType; timestamp: string; response_time: number | null }[];
}

export function useServices() {
  const [services, setServices] = useState<ServiceWithStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const supabase = useMemo(() => createClient(), []);

  useEffect(() => {
    async function fetchServices() {
      try {
        const { data: servicesData, error: servicesError } = await supabase
          .from('services')
          .select(`
            *,
            service_status_logs(status, timestamp, response_time)
          `)
          .order('sort_order', { ascending: true })
          .order('created_at', { ascending: true })
          .order('timestamp', { referencedTable: 'service_status_logs', ascending: false })
          .limit(1, { referencedTable: 'service_status_logs' });

        if (servicesError) throw servicesError;

        const servicesWithStatus = ((servicesData as ServiceWithLatestLog[]) || []).map((service) => {
          const latestLog = service.service_status_logs?.[0];
          return {
            id: service.id,
            name: service.name,
            url: service.url,
            threshold_ms: service.threshold_ms,
            created_at: service.created_at,
            sort_order: service.sort_order,
            currentStatus: latestLog?.status ?? 'OK',
            lastChecked: latestLog?.timestamp ?? null,
            responseTime: latestLog?.response_time ?? null,
            uptime30d: null,
          } as ServiceWithStatus;
        });

        setServices(servicesWithStatus);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to fetch services');
      } finally {
        setLoading(false);
      }
    }

    fetchServices();
  }, [supabase]);

  return { services, loading, error };
}

export type SummaryByDate = Map<string, DailyStatusSummary[]>;

export function useUptimeData(days: number = 90) {
  const [data, setData] = useState<DailyStatusSummary[]>([]);
  const [summaryByDate, setSummaryByDate] = useState<SummaryByDate>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const supabase = useMemo(() => createClient(), []);

  useEffect(() => {
    async function fetchUptimeData() {
      const startDate = new Date();
      startDate.setDate(startDate.getDate() - days);
      const startKey = startDate.toISOString().split('T')[0];

      try {
        const summaryData = await fetchAllRows<DailyStatusSummary>(() =>
          supabase
            .from('daily_status_summary')
            .select(`
              *,
              services:service_id (name, url, sort_order)
            `)
            .gte('date', startKey)
            .order('date', { ascending: true })
            .order('service_id', { ascending: true })
        );

        // 날짜별 Map 구조로 사전 처리
        const dateMap = new Map<string, DailyStatusSummary[]>();
        summaryData.forEach((item) => {
          if (!dateMap.has(item.date)) {
            dateMap.set(item.date, []);
          }
          dateMap.get(item.date)!.push(item);
        });
        // 날짜별 목록(이력 페이지 상세)은 관리 화면에서 정한 서비스 순서로 보여 준다
        const byServiceOrder = (a: DailyStatusSummary, b: DailyStatusSummary) =>
          (a.services?.sort_order ?? Number.MAX_SAFE_INTEGER) - (b.services?.sort_order ?? Number.MAX_SAFE_INTEGER);
        dateMap.forEach((items) => items.sort(byServiceOrder));

        setData(summaryData);
        setSummaryByDate(dateMap);
        setError(null);
      } catch (err) {
        // 부분 데이터를 완전한 것처럼 렌더링하지 않는다(원래 버그 재현 방지)
        setError(err instanceof Error ? err.message : 'Failed to fetch uptime data');
        console.error('useUptimeData fetch failed:', err);
      } finally {
        setLoading(false);
      }
    }

    fetchUptimeData();
  }, [days, supabase]);

  return { data, summaryByDate, loading, error };
}
