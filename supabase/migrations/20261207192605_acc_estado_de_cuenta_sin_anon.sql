-- Al recrear acc_report_party_statement (20261207192536), los privilegios por defecto del esquema le dieron EXECUTE a
-- anon. Antes no lo tenía (ni lo tiene ningún otro informe acc_report_*): se lo saca para que quede como estaba. La
-- función igual exige acceso a Administración (acc_assert_buyer) y es INVOKER con RLS: no exponía datos.
revoke execute on function public.acc_report_party_statement(uuid, uuid, uuid, date, date, jsonb, integer, uuid) from anon;
