"""one assignment per task and day, versions, task archive; merges existing duplicates first

Revision ID: b8c9d0e1f2a3
Revises: a7b8c9d0e1f2
"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = 'b8c9d0e1f2a3'
down_revision: Union[str, Sequence[str], None] = 'a7b8c9d0e1f2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('assignments', sa.Column('version', sa.Integer(), nullable=False, server_default='1'))
    op.add_column('assignments', sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()))
    op.add_column('assignments', sa.Column('updated_by', sa.String(), nullable=True))
    op.add_column('task_templates', sa.Column('archived_at', sa.DateTime(timezone=True), nullable=True))
    run = lambda sql: op.get_bind().execute(sa.text(sql))

    # 1. שיבוץ בלי פירוט שעות שמתמזג עם שיבוץ שיש לו פירוט היה מאבד את השעות שלו: מפרטים אותו קודם.
    #    רק בקבוצות כפולות; שיבוצים ישנים רגילים נשארים כמו שהם.
    run('''CREATE TEMP TABLE dup ON COMMIT DROP AS
           SELECT id, first_value(id) OVER w AS keep, "taskId" FROM assignments
           WINDOW w AS (PARTITION BY date, "taskId" ORDER BY id)''')
    run('DELETE FROM dup d WHERE NOT EXISTS (SELECT 1 FROM dup e WHERE e.keep = d.keep AND e.id <> d.id)')
    run('''CREATE TEMP TABLE bounds ON COMMIT DROP AS
           SELECT id, s, CASE WHEN e > s THEN e ELSE e + 1440 END AS e FROM (
             SELECT id, split_part("startTime", ':', 1)::int * 60 + split_part("startTime", ':', 2)::int AS s,
                    CASE WHEN "endTime" = '23:59' THEN 1440
                         ELSE split_part("endTime", ':', 1)::int * 60 + split_part("endTime", ':', 2)::int END AS e
             FROM task_templates WHERE "startTime" ~ '^[0-2][0-9]:[0-5][0-9]$' AND "endTime" ~ '^[0-2][0-9]:[0-5][0-9]$') x''')
    run('''INSERT INTO hour_slots (id, assignment_id, hour)
           SELECT gen_random_uuid()::text, d.id, lpad((m / 60 % 24)::text, 2, '0') || ':' || lpad((m % 60)::text, 2, '0')
           FROM dup d JOIN bounds b ON b.id = d."taskId" CROSS JOIN LATERAL generate_series(b.s, b.e - 1, 60) m
           WHERE NOT EXISTS (SELECT 1 FROM hour_slots h WHERE h.assignment_id = d.id)''')
    run('''INSERT INTO hour_slot_soldiers (id, hour_slot_id, soldier_id)
           SELECT gen_random_uuid()::text, h.id, s.soldier_id
           FROM dup d JOIN hour_slots h ON h.assignment_id = d.id JOIN assignment_soldiers s ON s.assignment_id = d.id
           WHERE NOT EXISTS (SELECT 1 FROM hour_slots h2 JOIN hour_slot_soldiers x ON x.hour_slot_id = h2.id
                             WHERE h2.assignment_id = d.id)''')

    # 2. משימות שמתחילות בחצי שעה: "07:00" הישן הופך ל-"07:30"
    run('''UPDATE hour_slots h SET hour = substr(h.hour, 1, 3) || substr(t."startTime", 4, 2)
           FROM assignments a JOIN task_templates t ON t.id = a."taskId"
           WHERE a.id = h.assignment_id AND t."startTime" ~ '^[0-2][0-9]:[0-5][0-9]$'
             AND substr(t."startTime", 4, 2) <> '00' AND h.hour LIKE '__:00' ''')

    # 3. איחוד: כל החיילים והשעות עוברים לשיבוץ אחד
    run('UPDATE assignment_soldiers s SET assignment_id = d.keep FROM dup d WHERE d.id = s.assignment_id')
    run('UPDATE hour_slots h SET assignment_id = d.keep FROM dup d WHERE d.id = h.assignment_id')
    run('DELETE FROM assignments a USING dup d WHERE d.id = a.id AND d.keep <> a.id')
    run('''UPDATE hour_slot_soldiers x SET hour_slot_id = k.keep FROM (
             SELECT id, min(id) OVER (PARTITION BY assignment_id, hour) AS keep FROM hour_slots) k
           WHERE k.id = x.hour_slot_id AND k.keep <> k.id''')
    for table, cols in (('hour_slots', 'assignment_id, hour'), ('hour_slot_soldiers', 'hour_slot_id, soldier_id'),
                        ('assignment_soldiers', 'assignment_id, soldier_id'), ('soldier_extra_permissions', 'soldier_id, permission')):
        run(f'''DELETE FROM {table} WHERE id IN (SELECT id FROM (
                  SELECT id, row_number() OVER (PARTITION BY {cols} ORDER BY id) AS n FROM {table}) r WHERE n > 1)''')

    # 4. הרשימה הכללית = איחוד השעות. בלי זה נשארים שיבוצים שלא מוצגים לאיש וחוסמים יצירה.
    run('''INSERT INTO assignment_soldiers (id, assignment_id, soldier_id)
           SELECT gen_random_uuid()::text, q.a, q.s FROM (
             SELECT DISTINCT h.assignment_id AS a, x.soldier_id AS s FROM hour_slots h JOIN hour_slot_soldiers x ON x.hour_slot_id = h.id) q
           WHERE NOT EXISTS (SELECT 1 FROM assignment_soldiers z WHERE z.assignment_id = q.a AND z.soldier_id = q.s)''')

    op.create_unique_constraint('uq_assignment_date_task', 'assignments', ['date', 'taskId'])
    op.create_unique_constraint('uq_assignment_soldier', 'assignment_soldiers', ['assignment_id', 'soldier_id'])
    op.create_unique_constraint('uq_hour_slot', 'hour_slots', ['assignment_id', 'hour'])
    op.create_unique_constraint('uq_hour_slot_soldier', 'hour_slot_soldiers', ['hour_slot_id', 'soldier_id'])
    op.create_unique_constraint('uq_soldier_permission', 'soldier_extra_permissions', ['soldier_id', 'permission'])
    op.create_index('ix_assignment_soldier_soldier', 'assignment_soldiers', ['soldier_id'])
    op.create_index('ix_hour_slot_soldier_soldier', 'hour_slot_soldiers', ['soldier_id'])


def downgrade() -> None:
    op.drop_index('ix_hour_slot_soldier_soldier', table_name='hour_slot_soldiers')
    op.drop_index('ix_assignment_soldier_soldier', table_name='assignment_soldiers')
    op.drop_constraint('uq_soldier_permission', 'soldier_extra_permissions', type_='unique')
    op.drop_constraint('uq_hour_slot_soldier', 'hour_slot_soldiers', type_='unique')
    op.drop_constraint('uq_hour_slot', 'hour_slots', type_='unique')
    op.drop_constraint('uq_assignment_soldier', 'assignment_soldiers', type_='unique')
    op.drop_constraint('uq_assignment_date_task', 'assignments', type_='unique')
    op.drop_column('task_templates', 'archived_at')
    op.drop_column('assignments', 'updated_by')
    op.drop_column('assignments', 'updated_at')
    op.drop_column('assignments', 'version')
