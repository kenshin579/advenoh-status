'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { createClient } from '@/lib/supabase';
import type { Service, CreateServiceInput, UpdateServiceInput, ServiceInsert, ServiceUpdate } from '@/types';

export function useAdminServices() {
  const [services, setServices] = useState<Service[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const supabase = useMemo(() => createClient(), []);

  // 서비스 목록 조회
  const fetchServices = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const { data, error: fetchError } = await supabase
        .from('services')
        .select('*')
        .order('sort_order', { ascending: true })
        .order('created_at', { ascending: true });

      if (fetchError) throw fetchError;
      setServices(data || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load services.');
    } finally {
      setLoading(false);
    }
  }, [supabase]);

  // 서비스 생성
  const createService = async (input: CreateServiceInput): Promise<boolean> => {
    try {
      const insertData: ServiceInsert = {
        name: input.name,
        url: input.url,
        threshold_ms: input.threshold_ms ?? 3000,
      };
      const { data, error: insertError } = await supabase
        .from('services')
        .insert(insertData)
        .select();

      if (insertError) {
        if (insertError.code === '23505') {
          setError('This URL is already registered.');
        } else {
          setError(insertError.message);
        }
        return false;
      }

      // 생성된 데이터가 없으면 권한 문제
      if (!data || data.length === 0) {
        setError('Failed to create service. You may not have permission.');
        return false;
      }

      await fetchServices();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create service.');
      return false;
    }
  };

  // 서비스 수정
  const updateService = async (id: string, input: UpdateServiceInput): Promise<boolean> => {
    try {
      const updateData: ServiceUpdate = {};
      if (input.name !== undefined) updateData.name = input.name;
      if (input.url !== undefined) updateData.url = input.url;
      if (input.threshold_ms !== undefined) updateData.threshold_ms = input.threshold_ms;

      const { data, error: updateError } = await supabase
        .from('services')
        .update(updateData)
        .eq('id', id)
        .select();

      if (updateError) {
        setError(updateError.message);
        return false;
      }

      // 업데이트된 행이 없으면 권한 문제
      if (!data || data.length === 0) {
        setError('Failed to update service. You may not have permission.');
        return false;
      }

      await fetchServices();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update service.');
      return false;
    }
  };

  // 서비스 삭제
  const deleteService = async (id: string): Promise<boolean> => {
    try {
      const { data, error: deleteError } = await supabase
        .from('services')
        .delete()
        .eq('id', id)
        .select();

      if (deleteError) {
        setError(deleteError.message);
        return false;
      }

      // 삭제된 행이 없으면 권한 문제
      if (!data || data.length === 0) {
        setError('Failed to delete service. You may not have permission.');
        return false;
      }

      await fetchServices();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete service.');
      return false;
    }
  };

  // 순서 변경: 화면 순서를 먼저 바꾸고 전체 순서를 reorder_services 한 번으로 저장한다.
  // 저장이 실패하면 원래 순서로 되돌려 화면과 DB가 어긋나지 않게 한다.
  const reorderServices = async (ids: string[]): Promise<boolean> => {
    const previous = services;
    const byId = new Map(previous.map((s) => [s.id, s]));
    const next = ids.flatMap((id, i) => {
      const service = byId.get(id);
      return service ? [{ ...service, sort_order: i + 1 }] : [];
    });
    setServices(next);
    setError(null);

    let failure: string | null = null;
    try {
      const { error: rpcError } = await supabase.rpc('reorder_services', { ids });
      if (rpcError) failure = rpcError.message;
    } catch (err) {
      failure = err instanceof Error ? err.message : 'unknown error';
    }
    if (failure) {
      setServices(previous);
      setError(`Failed to save the new order: ${failure}`);
      return false;
    }
    return true;
  };

  useEffect(() => {
    fetchServices();
  }, [fetchServices]);

  return {
    services,
    loading,
    error,
    createService,
    updateService,
    deleteService,
    reorderServices,
    refresh: fetchServices,
    clearError: () => setError(null),
  };
}
