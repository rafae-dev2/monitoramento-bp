-- ============================================================================
-- Monitoramento BP — Sincronização de Sala COA/FLOW em Tempo Real (Supabase Free)
-- ----------------------------------------------------------------------------
-- Garante que todos os computadores, TVs e celulares na sala COA/FLOW recebam
-- exatamente os mesmos alertas confirmados, cientes (ACK), tratativas e
-- encerramentos em segundos, sem perder nenhum alarme mesmo se o stream SGPA
-- de um dos PCs piscar ou ficar em segundo plano.
--
-- Otimização rigorosa para Supabase Free (500 MB disco / 5 GB egress mensal):
--   • Armazena SOMENTE alertas confirmados e ações (ACK/tratativa/encerrado),
--     NUNCA telemetria bruta de centenas de máquinas;
--   • Deduplicação idempotente por `chave_evento` (ON CONFLICT DO UPDATE);
--   • Limite rígido de 2 KB por payload e lote máx. de 15 eventos;
--   • Retenção automática sem pg_cron (a cada 15 min): apaga > 12h e mantém
--     no máximo 500 linhas (< 0,5 MB de disco permanente);
--   • Cursor incremental (`sinceSeq`) para tráfego mínimo (egress < 1% da cota).
-- ============================================================================

create table if not exists public.pwa_sync_eventos (
  seq            bigserial   primary key,
  chave_evento   text        not null unique
                 check (char_length(chave_evento) between 3 and 160),
  tipo           text        not null
                 check (tipo in ('alerta', 'encerrado', 'ack', 'tratativa', 'vinhaca')),
  origem         text        not null default ''
                 check (char_length(origem) <= 64),
  setor          text        not null default 'todos'
                 check (setor in ('todos', 'COA', 'FLOW')),
  numero         text,
  regra          text,
  payload        jsonb       not null default '{}'::jsonb,
  atualizado_em  timestamptz not null default now()
);

comment on table public.pwa_sync_eventos is
  'Fila curta de sincronização em tempo real da sala COA/FLOW (alertas confirmados, ACK, tratativas, encerramentos e snapshot vivo 1-linha da Vinhaça). Retenção automática <= 12h e máx. 500 linhas.';

create index if not exists pwa_sync_eventos_atualizado_idx
  on public.pwa_sync_eventos (atualizado_em desc);

create table if not exists public.pwa_sync_meta (
  singleton       boolean     primary key default true check (singleton = true),
  last_cleanup_at timestamptz
);

insert into public.pwa_sync_meta (singleton, last_cleanup_at)
values (true, now())
on conflict (singleton) do nothing;

alter table public.pwa_sync_eventos enable row level security;
alter table public.pwa_sync_meta enable row level security;
revoke all on table public.pwa_sync_eventos from public, anon, authenticated;
revoke all on table public.pwa_sync_meta from public, anon, authenticated;

create or replace function public.pwa_sync_rpc(
  p_action text,
  p_data jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $pwa_sync_rpc$
declare
  v_item jsonb;
  v_chave text;
  v_tipo text;
  v_filtro_tipo text;
  v_origem text;
  v_setor text;
  v_numero text;
  v_regra text;
  v_payload jsonb;
  v_max_bytes integer;
  v_since bigint;
  v_limit integer;
  v_max_seq bigint;
  v_last_cleanup timestamptz;
  v_eventos jsonb := '[]'::jsonb;
  v_gravados integer := 0;
begin
  if p_action is null or p_data is null or jsonb_typeof(p_data) is distinct from 'object' then
    return jsonb_build_object('ok', false, 'error', 'invalid_data');
  end if;

  case p_action
    when 'publicar' then
      if jsonb_typeof(p_data->'eventos') is distinct from 'array' then
        return jsonb_build_object('ok', false, 'error', 'invalid_events');
      end if;

      for v_item in
        select elem
          from jsonb_array_elements(p_data->'eventos') with ordinality as t(elem, ord)
         where ord <= 15
      loop
        if jsonb_typeof(v_item) is distinct from 'object' then
          continue;
        end if;

        v_chave := left(btrim(coalesce(v_item->>'chaveEvento', '')), 160);
        v_tipo := lower(btrim(coalesce(v_item->>'tipo', '')));
        v_origem := left(btrim(coalesce(v_item->>'origem', '')), 64);
        v_setor := case
          when upper(coalesce(v_item->>'setor', '')) = 'COA' then 'COA'
          when upper(coalesce(v_item->>'setor', '')) = 'FLOW' then 'FLOW'
          else 'todos'
        end;
        v_numero := nullif(left(btrim(coalesce(v_item->>'numero', '')), 24), '');
        v_regra := nullif(left(btrim(coalesce(v_item->>'regra', '')), 64), '');
        v_payload := case
          when jsonb_typeof(v_item->'payload') = 'object' then v_item->'payload'
          else '{}'::jsonb
        end;
        v_max_bytes := case when v_tipo = 'vinhaca' then 16384 else 2048 end;

        if length(v_chave) < 3
           or v_tipo not in ('alerta', 'encerrado', 'ack', 'tratativa', 'vinhaca')
           or octet_length(v_payload::text) > v_max_bytes then
          continue;
        end if;

        -- Remove qualquer campo sensível acidental
        v_payload := v_payload - 'token' - 'senha' - 'password' - 'apiKey' - 'geminiKey';

        insert into public.pwa_sync_eventos (
          chave_evento, tipo, origem, setor, numero, regra, payload, atualizado_em
        ) values (
          v_chave, v_tipo, v_origem, v_setor, v_numero, v_regra, v_payload, now()
        )
        on conflict (chave_evento) do update set
          seq = case
            when public.pwa_sync_eventos.tipo is distinct from excluded.tipo
              or public.pwa_sync_eventos.payload is distinct from excluded.payload
            then nextval(pg_get_serial_sequence('public.pwa_sync_eventos', 'seq'))
            else public.pwa_sync_eventos.seq
          end,
          tipo = excluded.tipo,
          origem = excluded.origem,
          setor = excluded.setor,
          numero = coalesce(excluded.numero, public.pwa_sync_eventos.numero),
          regra = coalesce(excluded.regra, public.pwa_sync_eventos.regra),
          payload = excluded.payload,
          atualizado_em = now();

        v_gravados := v_gravados + 1;
      end loop;

      -- Auto-limpeza econômica (no máx. 1x a cada 15 min) protegendo disco do Supabase Free
      select m.last_cleanup_at
        into v_last_cleanup
        from public.pwa_sync_meta as m
       where m.singleton is true;

      if v_last_cleanup is null or v_last_cleanup < now() - interval '15 minutes' then
        update public.pwa_sync_meta
           set last_cleanup_at = now()
         where singleton is true;

        delete from public.pwa_sync_eventos
         where seq in (
           select e.seq
             from public.pwa_sync_eventos as e
            where e.atualizado_em < now() - interval '12 hours'
            limit 500
         );

        delete from public.pwa_sync_eventos
         where seq in (
           select e.seq
             from public.pwa_sync_eventos as e
            order by e.seq desc
            offset 500
         );
      end if;

      select coalesce(max(seq), 0) into v_max_seq from public.pwa_sync_eventos;
      return jsonb_build_object('ok', true, 'gravados', v_gravados, 'seq', v_max_seq);

    when 'listar' then
      v_since := greatest(0, coalesce((p_data->>'sinceSeq')::bigint, 0));
      v_limit := least(40, greatest(1, coalesce((p_data->>'limit')::integer, 25)));
      v_filtro_tipo := lower(btrim(coalesce(p_data->>'tipo', '')));

      if v_filtro_tipo = 'vinhaca' then
        select coalesce(max(seq), 0) into v_max_seq
          from public.pwa_sync_eventos
         where tipo = 'vinhaca';

        select coalesce(
          jsonb_agg(
            jsonb_build_object(
              'seq', sub.seq,
              'chaveEvento', sub.chave_evento,
              'tipo', sub.tipo,
              'origem', sub.origem,
              'setor', sub.setor,
              'numero', sub.numero,
              'regra', sub.regra,
              'payload', sub.payload,
              'atualizadoEm', sub.atualizado_em
            )
            order by sub.seq asc
          ),
          '[]'::jsonb
        )
        into v_eventos
        from (
          select seq, chave_evento, tipo, origem, setor, numero, regra, payload, atualizado_em
            from public.pwa_sync_eventos
           where tipo = 'vinhaca'
             and seq > v_since
             and atualizado_em >= now() - interval '15 minutes'
           order by seq desc
           limit 2
        ) as sub;

        return jsonb_build_object('ok', true, 'seq', v_max_seq, 'eventos', v_eventos);
      end if;

      select coalesce(max(seq), 0) into v_max_seq
        from public.pwa_sync_eventos
       where tipo <> 'vinhaca';

      if v_since = 0 then
        -- Primeiro contato: catch-up enxuto dos últimos 10 minutos (máx. 20 eventos)
        select coalesce(
          jsonb_agg(
            jsonb_build_object(
              'seq', sub.seq,
              'chaveEvento', sub.chave_evento,
              'tipo', sub.tipo,
              'origem', sub.origem,
              'setor', sub.setor,
              'numero', sub.numero,
              'regra', sub.regra,
              'payload', sub.payload,
              'atualizadoEm', sub.atualizado_em
            )
            order by sub.seq asc
          ),
          '[]'::jsonb
        )
        into v_eventos
        from (
          select seq, chave_evento, tipo, origem, setor, numero, regra, payload, atualizado_em
            from public.pwa_sync_eventos
           where tipo <> 'vinhaca'
             and atualizado_em >= now() - interval '10 minutes'
           order by seq desc
           limit least(v_limit, 20)
        ) as sub;
      else
        select coalesce(
          jsonb_agg(
            jsonb_build_object(
              'seq', sub.seq,
              'chaveEvento', sub.chave_evento,
              'tipo', sub.tipo,
              'origem', sub.origem,
              'setor', sub.setor,
              'numero', sub.numero,
              'regra', sub.regra,
              'payload', sub.payload,
              'atualizadoEm', sub.atualizado_em
            )
            order by sub.seq asc
          ),
          '[]'::jsonb
        )
        into v_eventos
        from (
          select seq, chave_evento, tipo, origem, setor, numero, regra, payload, atualizado_em
            from public.pwa_sync_eventos
           where tipo <> 'vinhaca'
             and seq > v_since
             and atualizado_em >= now() - interval '20 minutes'
           order by seq asc
           limit v_limit
        ) as sub;
      end if;

      return jsonb_build_object(
        'ok', true,
        'seq', v_max_seq,
        'eventos', v_eventos
      );

    else
      return jsonb_build_object('ok', false, 'error', 'unknown_action');
  end case;
end;
$pwa_sync_rpc$;

revoke all on function public.pwa_sync_rpc(text, jsonb) from public;
grant execute on function public.pwa_sync_rpc(text, jsonb) to anon, authenticated, service_role;
notify pgrst, 'reload schema';
