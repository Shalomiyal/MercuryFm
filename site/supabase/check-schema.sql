-- Check if tenant schema and tables exist
-- Run in Supabase SQL Editor

select schema_name 
from information_schema.schemata 
where schema_name = 'org_mercuryfm';

select table_name 
from information_schema.tables 
where table_schema = 'org_mercuryfm' 
and table_name in ('members', 'rooms', 'room_status_history', 'daily_tasks', 'daily_assignments', 'task_templates');