-- 009_service_sort_order.sql
-- 관리 화면에서 손잡이로 끌어 정한 서비스 순서를 저장한다.
-- 관리 화면·대시보드·이력 페이지가 이 순서로 서비스를 보여 준다.
--
-- - 처음 값은 등록 순(created_at 오름차순, 같은 시각이면 id 순)으로 1부터 채운다.
-- - 새 서비스는 트리거가 "지금 가장 큰 번호 + 1"을 붙여 맨 아래로 보낸다.
-- - 순서 변경은 reorder_services(ids) 하나로 전체 순서를 한 트랜잭션에서 다시 매긴다.
--   일부만 바뀐 채 남지 않도록, 실패하면 아무것도 바뀌지 않는다.

ALTER TABLE public.services ADD COLUMN sort_order INT;

UPDATE public.services s
SET sort_order = o.pos
FROM (
  SELECT id, ROW_NUMBER() OVER (ORDER BY created_at, id) AS pos
  FROM public.services
) o
WHERE s.id = o.id;

ALTER TABLE public.services ALTER COLUMN sort_order SET NOT NULL;

-- 새 서비스는 맨 아래로. INSERT 가 sort_order 를 주지 않으면 최댓값 + 1 을 붙인다.
-- SECURITY INVOKER 라 INSERT 하는 사용자 권한으로 돈다("Public read access for services" 로 MAX 를 읽는다).
CREATE OR REPLACE FUNCTION public.set_service_sort_order()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.sort_order IS NULL THEN
    SELECT COALESCE(MAX(sort_order), 0) + 1 INTO NEW.sort_order FROM public.services;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER services_set_sort_order
  BEFORE INSERT ON public.services
  FOR EACH ROW EXECUTE FUNCTION public.set_service_sort_order();

-- 화면 순서대로 받은 서비스 id 전체로 sort_order 를 1부터 다시 매긴다.
-- SECURITY INVOKER: "Admin can update services" RLS 정책이 그대로 적용된다.
-- admin 이 아니면 RLS 가 행을 걸러 갱신 수가 모자라므로 예외를 던져 전체를 되돌린다.
CREATE OR REPLACE FUNCTION public.reorder_services(ids UUID[])
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  total INT;
  given INT := COALESCE(cardinality(ids), 0);
  distinct_given INT;
  updated INT;
BEGIN
  SELECT COUNT(*) INTO total FROM public.services;
  SELECT COUNT(DISTINCT x) INTO distinct_given FROM unnest(ids) AS x;

  IF given <> total OR distinct_given <> total THEN
    RAISE EXCEPTION 'reorder_services: ids must list every service exactly once (% ids, % distinct, % services)',
      given, distinct_given, total
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.services s
  SET sort_order = o.pos
  FROM unnest(ids) WITH ORDINALITY AS o(id, pos)
  WHERE s.id = o.id;

  GET DIAGNOSTICS updated = ROW_COUNT;
  IF updated <> total THEN
    RAISE EXCEPTION 'reorder_services: updated % of % services (unknown id or not permitted)', updated, total
      USING ERRCODE = '42501';
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.reorder_services(UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reorder_services(UUID[]) TO authenticated;

--rollback DROP FUNCTION IF EXISTS public.reorder_services(UUID[]);
--rollback DROP TRIGGER IF EXISTS services_set_sort_order ON public.services;
--rollback DROP FUNCTION IF EXISTS public.set_service_sort_order();
--rollback ALTER TABLE public.services DROP COLUMN IF EXISTS sort_order;
