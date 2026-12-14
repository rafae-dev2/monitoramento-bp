-- ============================================================================
-- Monitoramento BP — Telemetria Real de Ciclos, Paradas e Passos (Vinhaça)
-- ----------------------------------------------------------------------------
-- Persiste ciclos completos, em andamento e incompletos do Transporte de
-- Vinhaça no Supabase Free (500 MB disco / 5 GB egress mensal), gravando
-- cada passo (transição de fase/parada/fundo) e descontando rigorosamente
-- todas as paradas do ciclo líquido.
--
-- Orçamento Supabase Free:
--   • Grava apenas transições (passos) e ciclos compactos (NUNCA ticks GPS);
--   • Deduplicação idempotente por `ciclo_chave` e `passo_chave`;
--   • Retenção automática piggybacked (a cada 30 min):
--       - pwa_vinhaca_ciclos: 90 dias / máx. 30.000 linhas
--       - pwa_vinhaca_passos: 30 dias / máx. 120.000 linhas
--   • RLS habilitado; acesso direto revogado; exposto só via SECURITY DEFINER.
-- ============================================================================

create table if not exists public.pwa_vinhaca_ciclos (
  id                  bigserial    primary key,
  ciclo_chave         text         not null unique
                      check (char_length(ciclo_chave) between 4 and 120),
  frota               text         not null
                      check (char_length(frota) between 1 and 24),
  motorista           text         not null default '',
  ciclo_numero        integer      not null default 1,
  data_operacional    date         not null,
  turno_codigo        text         not null
                      check (turno_codigo in ('T1', 'T2', 'T3')),
  turno_chave         text         not null,
  status              text         not null default 'em_andamento'
                      check (status in ('em_andamento', 'fechado', 'incompleto', 'parada_turno')),
  cruzou_turno        boolean      not null default false,
  motivo_incompleto   text         not null default '',
  ultima_fase         text         not null default '',
  fundo_destino       text         not null default '',
  ultimo_fundo        text         not null default '',
  local_atual         text         not null default '',
  trator_frota        text         not null default '',
  trator_operador     text         not null default '',
  iniciado_em         timestamptz  not null,
  encerrado_em        timestamptz,
  ag_carreg_ms        bigint       not null default 0 check (ag_carreg_ms >= 0),
  carregando_ms       bigint       not null default 0 check (carregando_ms >= 0),
  ida_ms              bigint       not null default 0 check (ida_ms >= 0),
  ag_desc_ms          bigint       not null default 0 check (ag_desc_ms >= 0),
  descarga_ms         bigint       not null default 0 check (descarga_ms >= 0),
  volta_ms            bigint       not null default 0 check (volta_ms >= 0),
  total_liquido_ms    bigint       not null default 0 check (total_liquido_ms >= 0),
  total_paradas_ms    bigint       not null default 0 check (total_paradas_ms >= 0),
  total_bruto_ms      bigint       not null default 0 check (total_bruto_ms >= 0),
  volume_m3           numeric(6,1) not null default 60.0,
  paradas             jsonb        not null default '[]'::jsonb,
  tempos_extra        jsonb        not null default '{}'::jsonb,
  origem              text         not null default '',
  atualizado_em       timestamptz  not null default now()
);

comment on table public.pwa_vinhaca_ciclos is
  'Ciclos produtivos (em andamento, fechados e incompletos) do Transporte de Vinhaça com paradas por fundo e ciclo líquido descontado.';

create index if not exists pwa_vinhaca_ciclos_turno_idx
  on public.pwa_vinhaca_ciclos (data_operacional desc, turno_codigo, status);

create index if not exists pwa_vinhaca_ciclos_frota_idx
  on public.pwa_vinhaca_ciclos (frota, iniciado_em desc);

create index if not exists pwa_vinhaca_ciclos_atualizado_idx
  on public.pwa_vinhaca_ciclos (atualizado_em desc);

create table if not exists public.pwa_vinhaca_passos (
  id                  bigserial    primary key,
  passo_chave         text         not null unique
                      check (char_length(passo_chave) between 4 and 160),
  ciclo_chave         text         not null
                      check (char_length(ciclo_chave) between 4 and 120),
  ordem               integer      not null default 1,
  frota               text         not null
                      check (char_length(frota) between 1 and 24),
  motorista           text         not null default '',
  data_operacional    date         not null,
  turno_codigo        text         not null
                      check (turno_codigo in ('T1', 'T2', 'T3')),
  turno_chave         text         not null,
  fase                text         not null default '',
  eh_parada           boolean      not null default false,
  parada_tipo         text         not null default '',
  parada_codigo       text         not null default '',
  parada_rotulo       text         not null default '',
  operacao            text         not null default '',
  fundo_codigo        text         not null default '',
  fundo_rotulo        text         not null default '',
  local_desc          text         not null default '',
  cerca_nome          text         not null default '',
  trator_frota        text         not null default '',
  inicio_em           timestamptz  not null,
  fim_em              timestamptz  not null,
  duracao_ms          bigint       not null default 0 check (duracao_ms >= 0),
  vel_media_kmh       numeric(5,1) not null default 0,
  vel_max_kmh         numeric(5,1) not null default 0,
  dist_km             numeric(6,2) not null default 0,
  offline             boolean      not null default false,
  lat                 double precision,
  lon                 double precision,
  atualizado_em       timestamptz  not null default now()
);

comment on table public.pwa_vinhaca_passos is
  'Registro cronológico passo a passo de cada fase e parada (com fundo/local) dos caminhões de Vinhaça. Retenção automática 30 dias / máx. 120k linhas.';

create index if not exists pwa_vinhaca_passos_ciclo_idx
  on public.pwa_vinhaca_passos (ciclo_chave, ordem asc);

create index if not exists pwa_vinhaca_passos_turno_idx
  on public.pwa_vinhaca_passos (data_operacional desc, turno_codigo, frota);

create table if not exists public.pwa_vinhaca_meta (
  singleton           boolean      primary key default true check (singleton = true),
  rev                 bigint       not null default 1,
  last_cleanup_at     timestamptz  not null default now()
);

insert into public.pwa_vinhaca_meta (singleton, rev, last_cleanup_at)
values (true, 1, now())
on conflict (singleton) do nothing;

alter table public.pwa_vinhaca_ciclos enable row level security;
alter table public.pwa_vinhaca_passos enable row level security;
alter table public.pwa_vinhaca_meta enable row level security;

revoke all on table public.pwa_vinhaca_ciclos from public, anon, authenticated;
revoke all on table public.pwa_vinhaca_passos from public, anon, authenticated;
revoke all on table public.pwa_vinhaca_meta from public, anon, authenticated;

create or replace function public.pwa_vinhaca_rpc(
  p_action text,
  p_data   jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $pwa_vinhaca_rpc$
declare
  v_item              jsonb;
  v_ciclos_gravados   integer := 0;
  v_passos_gravados   integer := 0;
  v_rev               bigint  := 1;
  v_last_cleanup      timestamptz;

  v_chave             text;
  v_frota             text;
  v_motorista         text;
  v_ciclo_num         integer;
  v_data_op           date;
  v_turno             text;
  v_turno_chave       text;
  v_status            text;
  v_ag_carreg         bigint;
  v_carreg            bigint;
  v_ida               bigint;
  v_ag_desc           bigint;
  v_desc              bigint;
  v_volta             bigint;
  v_liq               bigint;
  v_par               bigint;
  v_bruto             bigint;
  v_paradas           jsonb;
  v_iniciado          timestamptz;
  v_encerrado         timestamptz;
  v_p_inicio          timestamptz;
  v_p_fim             timestamptz;
  v_p_dur             bigint;

  v_d_ini             date;
  v_d_fim             date;
  v_filtro_turno      text;
  v_filtro_frota      text;
  v_incluir_passos    boolean;
  v_ativos            jsonb := '[]'::jsonb;
  v_fechados          jsonb := '[]'::jsonb;
  v_incompletos       jsonb := '[]'::jsonb;
  v_paradas_turno     jsonb := '[]'::jsonb;
  v_passos_out        jsonb := '[]'::jsonb;
  v_ciclo_row         jsonb := null;
begin
  if p_action is null or p_data is null or jsonb_typeof(p_data) is distinct from 'object' then
    return jsonb_build_object('ok', false, 'error', 'invalid_data');
  end if;

  case p_action
    when 'registrar_lote' then
      if jsonb_typeof(p_data->'ciclos') = 'array' then
        for v_item in
          select elem
            from jsonb_array_elements(p_data->'ciclos') with ordinality as t(elem, ord)
           where ord <= 30
        loop
          if jsonb_typeof(v_item) is distinct from 'object' then
            continue;
          end if;

          v_chave := left(btrim(coalesce(v_item->>'cicloChave', '')), 120);
          v_frota := left(btrim(coalesce(v_item->>'frota', '')), 24);
          if length(v_chave) < 4 or length(v_frota) < 1 then
            continue;
          end if;

          v_motorista := left(btrim(coalesce(v_item->>'motorista', '')), 80);
          v_ciclo_num := greatest(1, least(999, coalesce((v_item->>'cicloNumero')::integer, 1)));
          v_turno := case
            when upper(coalesce(v_item->>'turnoCodigo', '')) in ('T1', 'T2', 'T3')
              then upper(v_item->>'turnoCodigo')
            else 'T1'
          end;
          begin
            v_data_op := coalesce((v_item->>'dataOperacional')::date, ((now() at time zone 'America/Sao_Paulo') - interval '7 hours')::date);
          exception when others then
            v_data_op := ((now() at time zone 'America/Sao_Paulo') - interval '7 hours')::date;
          end;
          v_turno_chave := to_char(v_data_op, 'YYYY-MM-DD') || '|' || v_turno;
          v_status := case
            when lower(coalesce(v_item->>'status', '')) in ('em_andamento', 'fechado', 'incompleto', 'parada_turno')
              then lower(v_item->>'status')
            else 'em_andamento'
          end;

          v_ag_carreg := greatest(0, coalesce((v_item->'tempos'->>'aguardando_carregamento')::bigint, (v_item->>'agCarregMs')::bigint, 0));
          v_carreg    := greatest(0, coalesce((v_item->'tempos'->>'carregando')::bigint, (v_item->>'carregandoMs')::bigint, 0));
          v_ida       := greatest(0, coalesce((v_item->'tempos'->>'ida_carregado')::bigint, (v_item->>'idaMs')::bigint, 0));
          v_ag_desc   := greatest(0, coalesce((v_item->'tempos'->>'aguardando_descarregamento')::bigint, (v_item->>'agDescMs')::bigint, 0));
          v_desc      := greatest(0, coalesce((v_item->'tempos'->>'descarregando')::bigint, (v_item->>'descargaMs')::bigint, 0));
          v_volta     := greatest(0, coalesce((v_item->'tempos'->>'volta_vazio')::bigint, (v_item->>'voltaMs')::bigint, 0));

          v_paradas := case when jsonb_typeof(v_item->'paradas') = 'array' then v_item->'paradas' else '[]'::jsonb end;
          if octet_length(v_paradas::text) > 16384 then
            v_paradas := '[]'::jsonb;
          end if;

          -- Invariante rígido: ciclo líquido = apenas fases produtivas (SEMPRE descontando paradas)
          v_liq   := v_ag_carreg + v_carreg + v_ida + v_ag_desc + v_desc + v_volta;
          v_par   := greatest(0, coalesce((v_item->>'totalParadasMs')::bigint, 0));
          v_bruto := v_liq + v_par;

          v_iniciado := case
            when coalesce((v_item->>'iniciadoEm')::bigint, 0) > 0
              then to_timestamp(((v_item->>'iniciadoEm')::double precision) / 1000.0)
            else now()
          end;
          v_encerrado := case
            when coalesce((v_item->>'encerradoEm')::bigint, 0) > 0
              then to_timestamp(((v_item->>'encerradoEm')::double precision) / 1000.0)
            when v_status in ('fechado', 'incompleto', 'parada_turno')
              then now()
            else null
          end;

          insert into public.pwa_vinhaca_ciclos (
            ciclo_chave, frota, motorista, ciclo_numero, data_operacional, turno_codigo, turno_chave,
            status, cruzou_turno, motivo_incompleto, ultima_fase, fundo_destino, ultimo_fundo, local_atual,
            trator_frota, trator_operador, iniciado_em, encerrado_em,
            ag_carreg_ms, carregando_ms, ida_ms, ag_desc_ms, descarga_ms, volta_ms,
            total_liquido_ms, total_paradas_ms, total_bruto_ms, volume_m3, paradas, origem, atualizado_em
          ) values (
            v_chave, v_frota, v_motorista, v_ciclo_num, v_data_op, v_turno, v_turno_chave,
            v_status, coalesce((v_item->>'cruzouTurno')::boolean, false),
            left(coalesce(v_item->>'motivoIncompleto', ''), 120),
            left(coalesce(v_item->>'ultimaFase', ''), 48),
            left(coalesce(v_item->>'fundoDestino', ''), 80),
            left(coalesce(v_item->>'ultimoFundo', ''), 80),
            left(coalesce(v_item->>'localAtual', ''), 120),
            left(coalesce(v_item->>'tratorFrota', ''), 24),
            left(coalesce(v_item->>'tratorOperador', ''), 80),
            v_iniciado, v_encerrado,
            v_ag_carreg, v_carreg, v_ida, v_ag_desc, v_desc, v_volta,
            v_liq, v_par, v_bruto,
            greatest(0, least(200, coalesce((v_item->>'volumeM3')::numeric, 60.0))),
            v_paradas, left(coalesce(p_data->>'origem', ''), 64), now()
          )
          on conflict (ciclo_chave) do update set
            motorista         = case when excluded.motorista <> '' then excluded.motorista else pwa_vinhaca_ciclos.motorista end,
            ciclo_numero      = greatest(pwa_vinhaca_ciclos.ciclo_numero, excluded.ciclo_numero),
            status            = case
              when pwa_vinhaca_ciclos.status = 'fechado' then 'fechado'
              else excluded.status
            end,
            cruzou_turno      = pwa_vinhaca_ciclos.cruzou_turno or excluded.cruzou_turno,
            motivo_incompleto = case when excluded.motivo_incompleto <> '' then excluded.motivo_incompleto else pwa_vinhaca_ciclos.motivo_incompleto end,
            ultima_fase       = case when excluded.ultima_fase <> '' then excluded.ultima_fase else pwa_vinhaca_ciclos.ultima_fase end,
            fundo_destino     = case when excluded.fundo_destino <> '' then excluded.fundo_destino else pwa_vinhaca_ciclos.fundo_destino end,
            ultimo_fundo      = case when excluded.ultimo_fundo <> '' then excluded.ultimo_fundo else pwa_vinhaca_ciclos.ultimo_fundo end,
            local_atual       = case when excluded.local_atual <> '' then excluded.local_atual else pwa_vinhaca_ciclos.local_atual end,
            trator_frota      = case when excluded.trator_frota <> '' then excluded.trator_frota else pwa_vinhaca_ciclos.trator_frota end,
            trator_operador   = case when excluded.trator_operador <> '' then excluded.trator_operador else pwa_vinhaca_ciclos.trator_operador end,
            encerrado_em      = coalesce(excluded.encerrado_em, pwa_vinhaca_ciclos.encerrado_em),
            ag_carreg_ms      = greatest(pwa_vinhaca_ciclos.ag_carreg_ms, excluded.ag_carreg_ms),
            carregando_ms     = greatest(pwa_vinhaca_ciclos.carregando_ms, excluded.carregando_ms),
            ida_ms            = greatest(pwa_vinhaca_ciclos.ida_ms, excluded.ida_ms),
            ag_desc_ms        = greatest(pwa_vinhaca_ciclos.ag_desc_ms, excluded.ag_desc_ms),
            descarga_ms       = greatest(pwa_vinhaca_ciclos.descarga_ms, excluded.descarga_ms),
            volta_ms          = greatest(pwa_vinhaca_ciclos.volta_ms, excluded.volta_ms),
            total_liquido_ms  = greatest(pwa_vinhaca_ciclos.ag_carreg_ms, excluded.ag_carreg_ms)
                              + greatest(pwa_vinhaca_ciclos.carregando_ms, excluded.carregando_ms)
                              + greatest(pwa_vinhaca_ciclos.ida_ms, excluded.ida_ms)
                              + greatest(pwa_vinhaca_ciclos.ag_desc_ms, excluded.ag_desc_ms)
                              + greatest(pwa_vinhaca_ciclos.descarga_ms, excluded.descarga_ms)
                              + greatest(pwa_vinhaca_ciclos.volta_ms, excluded.volta_ms),
            total_paradas_ms  = greatest(pwa_vinhaca_ciclos.total_paradas_ms, excluded.total_paradas_ms),
            total_bruto_ms    = greatest(pwa_vinhaca_ciclos.ag_carreg_ms, excluded.ag_carreg_ms)
                              + greatest(pwa_vinhaca_ciclos.carregando_ms, excluded.carregando_ms)
                              + greatest(pwa_vinhaca_ciclos.ida_ms, excluded.ida_ms)
                              + greatest(pwa_vinhaca_ciclos.ag_desc_ms, excluded.ag_desc_ms)
                              + greatest(pwa_vinhaca_ciclos.descarga_ms, excluded.descarga_ms)
                              + greatest(pwa_vinhaca_ciclos.volta_ms, excluded.volta_ms)
                              + greatest(pwa_vinhaca_ciclos.total_paradas_ms, excluded.total_paradas_ms),
            paradas           = case
              when jsonb_array_length(excluded.paradas) >= jsonb_array_length(pwa_vinhaca_ciclos.paradas)
                then excluded.paradas
              else pwa_vinhaca_ciclos.paradas
            end,
            origem            = excluded.origem,
            atualizado_em     = now();

          v_ciclos_gravados := v_ciclos_gravados + 1;
        end loop;
      end if;

      if jsonb_typeof(p_data->'passos') = 'array' then
        for v_item in
          select elem
            from jsonb_array_elements(p_data->'passos') with ordinality as t(elem, ord)
           where ord <= 80
        loop
          if jsonb_typeof(v_item) is distinct from 'object' then
            continue;
          end if;

          v_chave := left(btrim(coalesce(v_item->>'passoChave', '')), 160);
          v_frota := left(btrim(coalesce(v_item->>'frota', '')), 24);
          if length(v_chave) < 4 or length(v_frota) < 1 or length(coalesce(v_item->>'cicloChave', '')) < 4 then
            continue;
          end if;

          v_turno := case
            when upper(coalesce(v_item->>'turnoCodigo', '')) in ('T1', 'T2', 'T3')
              then upper(v_item->>'turnoCodigo')
            else 'T1'
          end;
          begin
            v_data_op := coalesce((v_item->>'dataOperacional')::date, ((now() at time zone 'America/Sao_Paulo') - interval '7 hours')::date);
          exception when others then
            v_data_op := ((now() at time zone 'America/Sao_Paulo') - interval '7 hours')::date;
          end;
          v_turno_chave := to_char(v_data_op, 'YYYY-MM-DD') || '|' || v_turno;
          v_p_inicio := case
            when coalesce((v_item->>'inicioEm')::bigint, 0) > 0
              then to_timestamp(((v_item->>'inicioEm')::double precision) / 1000.0)
            else now()
          end;
          v_p_fim := case
            when coalesce((v_item->>'fimEm')::bigint, 0) > 0
              then to_timestamp(((v_item->>'fimEm')::double precision) / 1000.0)
            else v_p_inicio
          end;
          v_p_dur := greatest(0, coalesce((v_item->>'duracaoMs')::bigint, 0));

          insert into public.pwa_vinhaca_passos (
            passo_chave, ciclo_chave, ordem, frota, motorista, data_operacional, turno_codigo, turno_chave,
            fase, eh_parada, parada_tipo, parada_codigo, parada_rotulo, operacao,
            fundo_codigo, fundo_rotulo, local_desc, cerca_nome, trator_frota,
            inicio_em, fim_em, duracao_ms, vel_media_kmh, vel_max_kmh, dist_km, offline, lat, lon, atualizado_em
          ) values (
            v_chave, left(btrim(v_item->>'cicloChave'), 120),
            greatest(1, least(9999, coalesce((v_item->>'ordem')::integer, 1))),
            v_frota, left(btrim(coalesce(v_item->>'motorista', '')), 80),
            v_data_op, v_turno, v_turno_chave,
            left(coalesce(v_item->>'fase', ''), 48),
            coalesce((v_item->>'ehParada')::boolean, false),
            left(coalesce(v_item->>'paradaTipo', ''), 48),
            left(coalesce(v_item->>'paradaCodigo', ''), 24),
            left(coalesce(v_item->>'paradaRotulo', ''), 80),
            left(coalesce(v_item->>'operacao', ''), 120),
            left(coalesce(v_item->>'fundoCodigo', ''), 24),
            left(coalesce(v_item->>'fundoRotulo', ''), 80),
            left(coalesce(v_item->>'localDesc', ''), 120),
            left(coalesce(v_item->>'cercaNome', ''), 80),
            left(coalesce(v_item->>'tratorFrota', ''), 24),
            v_p_inicio, v_p_fim, v_p_dur,
            greatest(0, least(160, coalesce((v_item->>'velMediaKmh')::numeric, 0))),
            greatest(0, least(160, coalesce((v_item->>'velMaxKmh')::numeric, 0))),
            greatest(0, least(500, coalesce((v_item->>'distKm')::numeric, 0))),
            coalesce((v_item->>'offline')::boolean, false),
            (v_item->>'lat')::double precision,
            (v_item->>'lon')::double precision,
            now()
          )
          on conflict (passo_chave) do update set
            motorista     = case when excluded.motorista <> '' then excluded.motorista else pwa_vinhaca_passos.motorista end,
            fundo_codigo  = case when excluded.fundo_codigo <> '' then excluded.fundo_codigo else pwa_vinhaca_passos.fundo_codigo end,
            fundo_rotulo  = case when excluded.fundo_rotulo <> '' then excluded.fundo_rotulo else pwa_vinhaca_passos.fundo_rotulo end,
            local_desc    = case when excluded.local_desc <> '' then excluded.local_desc else pwa_vinhaca_passos.local_desc end,
            fim_em        = greatest(pwa_vinhaca_passos.fim_em, excluded.fim_em),
            duracao_ms    = greatest(pwa_vinhaca_passos.duracao_ms, excluded.duracao_ms),
            vel_media_kmh = excluded.vel_media_kmh,
            vel_max_kmh   = greatest(pwa_vinhaca_passos.vel_max_kmh, excluded.vel_max_kmh),
            dist_km       = greatest(pwa_vinhaca_passos.dist_km, excluded.dist_km),
            atualizado_em = now();

          v_passos_gravados := v_passos_gravados + 1;
        end loop;
      end if;

      update public.pwa_vinhaca_meta
         set rev = rev + 1
       where singleton = true
      returning rev, last_cleanup_at into v_rev, v_last_cleanup;

      -- Retenção automática piggybacked (a cada 30 min) para garantir Supabase Free (< 126 MB)
      if v_last_cleanup is null or v_last_cleanup < now() - interval '30 minutes' then
        delete from public.pwa_vinhaca_passos
         where atualizado_em < now() - interval '30 days';
        delete from public.pwa_vinhaca_passos
         where id in (
           select id from public.pwa_vinhaca_passos
            order by atualizado_em desc
           offset 120000
         );
        delete from public.pwa_vinhaca_ciclos
         where atualizado_em < now() - interval '90 days';
        delete from public.pwa_vinhaca_ciclos
         where id in (
           select id from public.pwa_vinhaca_ciclos
            order by atualizado_em desc
           offset 30000
         );
        update public.pwa_vinhaca_meta set last_cleanup_at = now() where singleton = true;
      end if;

      return jsonb_build_object(
        'ok', true,
        'ciclosGravados', v_ciclos_gravados,
        'passosGravados', v_passos_gravados,
        'rev', coalesce(v_rev, 1)
      );

    when 'consultar_turno' then
      v_turno_chave := btrim(coalesce(p_data->>'turnoChave', ''));
      select rev into v_rev from public.pwa_vinhaca_meta where singleton = true;

      if v_turno_chave = '' then
        v_data_op := ((now() at time zone 'America/Sao_Paulo') - interval '7 hours')::date;
        v_turno := case
          when extract(hour from (now() at time zone 'America/Sao_Paulo')) between 7 and 14 then 'T1'
          when extract(hour from (now() at time zone 'America/Sao_Paulo')) between 15 and 22 then 'T2'
          else 'T3'
        end;
        v_turno_chave := to_char(v_data_op, 'YYYY-MM-DD') || '|' || v_turno;
      end if;

      select coalesce(jsonb_agg(to_jsonb(c) order by c.atualizado_em desc), '[]'::jsonb)
        into v_ativos
        from public.pwa_vinhaca_ciclos c
       where c.turno_chave = v_turno_chave and c.status = 'em_andamento';

      select coalesce(jsonb_agg(to_jsonb(c) order by c.encerrado_em desc nulls last), '[]'::jsonb)
        into v_fechados
        from public.pwa_vinhaca_ciclos c
       where c.turno_chave = v_turno_chave and c.status = 'fechado';

      select coalesce(jsonb_agg(to_jsonb(c) order by c.atualizado_em desc), '[]'::jsonb)
        into v_incompletos
        from public.pwa_vinhaca_ciclos c
       where c.turno_chave = v_turno_chave and c.status = 'incompleto';

      select coalesce(jsonb_agg(to_jsonb(c) order by c.atualizado_em desc), '[]'::jsonb)
        into v_paradas_turno
        from public.pwa_vinhaca_ciclos c
       where c.turno_chave = v_turno_chave and c.status = 'parada_turno';

      return jsonb_build_object(
        'ok', true,
        'rev', coalesce(v_rev, 1),
        'turnoChave', v_turno_chave,
        'ativos', v_ativos,
        'fechados', v_fechados,
        'incompletos', v_incompletos,
        'paradasTurno', v_paradas_turno
      );

    when 'relatorio_supervisao' then
      begin
        v_d_ini := coalesce((p_data->>'dataInicio')::date, ((now() at time zone 'America/Sao_Paulo') - interval '7 hours')::date);
        v_d_fim := coalesce((p_data->>'dataFim')::date, v_d_ini);
      exception when others then
        v_d_ini := ((now() at time zone 'America/Sao_Paulo') - interval '7 hours')::date;
        v_d_fim := v_d_ini;
      end;
      if v_d_fim < v_d_ini then v_d_fim := v_d_ini; end if;
      if (v_d_fim - v_d_ini) > 31 then v_d_ini := v_d_fim - 31; end if;

      v_filtro_turno := upper(btrim(coalesce(p_data->>'turno', 'TODOS')));
      v_filtro_frota := btrim(coalesce(p_data->>'frota', ''));
      v_incluir_passos := coalesce((p_data->>'incluirPassos')::boolean, false);
      select rev into v_rev from public.pwa_vinhaca_meta where singleton = true;

      select coalesce(jsonb_agg(to_jsonb(c) order by c.data_operacional desc, c.turno_codigo asc, c.iniciado_em desc), '[]'::jsonb)
        into v_fechados
        from (
          select * from public.pwa_vinhaca_ciclos
           where data_operacional between v_d_ini and v_d_fim
             and (v_filtro_turno = 'TODOS' or turno_codigo = v_filtro_turno)
             and (v_filtro_frota = '' or frota = v_filtro_frota)
           order by data_operacional desc, iniciado_em desc
           limit 800
        ) c;

      if v_incluir_passos then
        select coalesce(jsonb_agg(to_jsonb(p) order by p.inicio_em asc), '[]'::jsonb)
          into v_passos_out
          from (
            select * from public.pwa_vinhaca_passos
             where data_operacional between v_d_ini and v_d_fim
               and (v_filtro_turno = 'TODOS' or turno_codigo = v_filtro_turno)
               and (v_filtro_frota = '' or frota = v_filtro_frota)
             order by inicio_em desc
             limit 600
          ) p;
      end if;

      return jsonb_build_object(
        'ok', true,
        'rev', coalesce(v_rev, 1),
        'dataInicio', to_char(v_d_ini, 'YYYY-MM-DD'),
        'dataFim', to_char(v_d_fim, 'YYYY-MM-DD'),
        'turno', v_filtro_turno,
        'ciclos', v_fechados,
        'passos', v_passos_out
      );

    when 'detalhar_ciclo' then
      v_chave := btrim(coalesce(p_data->>'cicloChave', ''));
      select to_jsonb(c) into v_ciclo_row
        from public.pwa_vinhaca_ciclos c
       where c.ciclo_chave = v_chave
       limit 1;

      select coalesce(jsonb_agg(to_jsonb(p) order by p.ordem asc, p.inicio_em asc), '[]'::jsonb)
        into v_passos_out
        from public.pwa_vinhaca_passos p
       where p.ciclo_chave = v_chave;

      return jsonb_build_object(
        'ok', true,
        'ciclo', v_ciclo_row,
        'passos', v_passos_out
      );

    when 'encerrar_turno' then
      v_turno_chave := btrim(coalesce(p_data->>'turnoChave', ''));
      if v_turno_chave <> '' then
        update public.pwa_vinhaca_ciclos
           set status = case when total_liquido_ms > 0 then 'incompleto' else 'parada_turno' end,
               motivo_incompleto = case when motivo_incompleto <> '' then motivo_incompleto else 'Fim de turno' end,
               encerrado_em = coalesce(encerrado_em, now()),
               atualizado_em = now()
         where turno_chave = v_turno_chave
           and status = 'em_andamento';
      end if;
      update public.pwa_vinhaca_meta set rev = rev + 1 where singleton = true returning rev into v_rev;
      return jsonb_build_object('ok', true, 'rev', coalesce(v_rev, 1));

    else
      return jsonb_build_object('ok', false, 'error', 'unknown_action');
  end case;
end;
$pwa_vinhaca_rpc$;

revoke all on function public.pwa_vinhaca_rpc(text, jsonb) from public;
grant execute on function public.pwa_vinhaca_rpc(text, jsonb) to anon, authenticated, service_role;
notify pgrst, 'reload schema';
