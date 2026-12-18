create schema relma_precios_privado;
revoke all on schema relma_precios_privado from public;
grant usage on schema relma_precios_privado to authenticated;

create table public.relma_precios_venta (
  id boolean primary key check (id),
  version integer not null default 0 check (version >= 0),
  precios jsonb not null default '{}'::jsonb check (jsonb_typeof(precios) = 'object'),
  actualizado_en timestamptz
);

insert into public.relma_precios_venta (id) values (true);

alter table public.relma_precios_venta enable row level security;
revoke all on public.relma_precios_venta from public, anon, authenticated;
grant select on public.relma_precios_venta to anon, authenticated;

create policy relma_precios_lectura on public.relma_precios_venta
  for select to anon, authenticated using (true);

create function relma_precios_privado.publicar(p_version integer, p_precios jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  catalogo public.relma_precios_venta%rowtype;
begin
  if (select auth.uid()) is null or
    (select auth.jwt() -> 'app_metadata' ->> 'relma_publica_precios') is distinct from 'true' then
    raise exception 'La cuenta no puede publicar precios' using errcode = '42501';
  end if;

  if p_version is null or p_precios is null or jsonb_typeof(p_precios) <> 'object'
    or p_precios = '{}'::jsonb or octet_length(p_precios::text) > 4000000 then
    raise exception 'Lista de precios inválida' using errcode = '22023';
  end if;

  if (select count(*) from jsonb_each(p_precios)) > 20000 or exists (
    select 1 from jsonb_each(p_precios) as producto(clave, datos)
    where length(clave) not between 1 and 100 or clave <> btrim(clave)
      or clave ~ '[[:cntrl:]]'
      or jsonb_typeof(datos) is distinct from 'object'
      or jsonb_typeof(datos -> 'descripcion') is distinct from 'string'
      or length(datos ->> 'descripcion') > 240
      or case when jsonb_typeof(datos -> 'precio') = 'number' then
        (datos ->> 'precio')::numeric not between 0.01 and 10000000
          or (datos ->> 'precio')::numeric <> round((datos ->> 'precio')::numeric, 2)
        else true
      end
  ) then
    raise exception 'La lista contiene precios o claves inválidos' using errcode = '22023';
  end if;

  update public.relma_precios_venta
     set precios = precios || p_precios,
         version = version + 1,
         actualizado_en = statement_timestamp()
   where id and version = p_version
   returning * into catalogo;

  if not found then
    raise exception 'La lista cambió desde la vista previa' using errcode = '40001';
  end if;

  return jsonb_build_object('version', catalogo.version, 'actualizado_en', catalogo.actualizado_en);
end;
$$;

revoke all on function relma_precios_privado.publicar(integer, jsonb) from public, anon, authenticated;
grant execute on function relma_precios_privado.publicar(integer, jsonb) to authenticated;

create function public.relma_publicar_precios_venta(p_version integer, p_precios jsonb)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select relma_precios_privado.publicar(p_version, p_precios);
$$;

revoke all on function public.relma_publicar_precios_venta(integer, jsonb) from public, anon, authenticated;
grant execute on function public.relma_publicar_precios_venta(integer, jsonb) to authenticated;
