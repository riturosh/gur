create or replace function public.merge_order_attribution(
  p_order_id uuid,
  p_top_level jsonb default '{}'::jsonb,
  p_meta_tracking jsonb default null,
  p_sms_sent jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_attribution jsonb;
  v_patch jsonb;
begin
  v_patch := coalesce(p_top_level, '{}'::jsonb) - 'meta_tracking' - 'sms_sent';

  update public.orders as o
  set attribution =
    coalesce(o.attribution, '{}'::jsonb)
    || v_patch
    || case
      when p_meta_tracking is null then '{}'::jsonb
      else jsonb_build_object(
        'meta_tracking',
        coalesce(o.attribution -> 'meta_tracking', '{}'::jsonb) || p_meta_tracking
      )
    end
    || case
      when p_sms_sent is null then '{}'::jsonb
      else jsonb_build_object(
        'sms_sent',
        coalesce(o.attribution -> 'sms_sent', '{}'::jsonb) || p_sms_sent
      )
    end
  where o.id = p_order_id
  returning o.attribution into v_attribution;

  if not found then
    raise exception 'Order % not found', p_order_id using errcode = 'P0002';
  end if;

  return v_attribution;
end;
$function$;

revoke all on function public.merge_order_attribution(uuid, jsonb, jsonb, jsonb) from public;
revoke all on function public.merge_order_attribution(uuid, jsonb, jsonb, jsonb) from anon;
revoke all on function public.merge_order_attribution(uuid, jsonb, jsonb, jsonb) from authenticated;
grant execute on function public.merge_order_attribution(uuid, jsonb, jsonb, jsonb) to service_role;
