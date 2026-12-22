"""token version, reset-code attempts, audit log, unique personal identifiers

Revision ID: a7b8c9d0e1f2
Revises: f6a7b8c9d0e1
"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = 'a7b8c9d0e1f2'
down_revision: Union[str, Sequence[str], None] = 'f6a7b8c9d0e1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('users', sa.Column('token_version', sa.Integer(), nullable=False, server_default='0'))
    op.add_column('reset_codes', sa.Column('attempts', sa.Integer(), nullable=False, server_default='0'))
    op.create_table(
        'audit_log',
        sa.Column('id', sa.String(), primary_key=True),
        sa.Column('at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column('actor_soldier_id', sa.String(), nullable=True),
        sa.Column('impersonator_user_id', sa.String(), nullable=True),
        sa.Column('action', sa.String(), nullable=False),
        sa.Column('target_id', sa.String(), nullable=True),
        sa.Column('detail', sa.Text(), nullable=True),
    )
    op.create_index('ix_audit_at', 'audit_log', ['at'])

    conn = op.get_bind()
    for col in ('personalNumber', 'idNumber'):
        conn.execute(sa.text(f'UPDATE soldiers SET "{col}" = NULLIF(TRIM("{col}"), \'\')'))
    # מספר אחד לא יכול לזהות שני חיילים, גם לא בשתי עמודות שונות. לא מנחשים מי הנכון: עוצרים ומפרטים.
    clash = conn.execute(sa.text(
        'SELECT DISTINCT a.id, b.id FROM soldiers a JOIN soldiers b ON a.id < b.id AND ('
        'a."personalNumber" IN (b."personalNumber", b."idNumber") OR a."idNumber" IN (b."personalNumber", b."idNumber"))'
    )).fetchall()
    if clash:
        raise RuntimeError("אותו מספר מזהה רשום ליותר מחייל אחד. תקן ידנית והרץ שוב. מזהי החיילים: "
                           + ", ".join(f"{a}/{b}" for a, b in clash))
    op.create_unique_constraint('uq_soldiers_personal_number', 'soldiers', ['personalNumber'])
    op.create_unique_constraint('uq_soldiers_id_number', 'soldiers', ['idNumber'])


def downgrade() -> None:
    op.drop_constraint('uq_soldiers_id_number', 'soldiers', type_='unique')
    op.drop_constraint('uq_soldiers_personal_number', 'soldiers', type_='unique')
    op.drop_table('audit_log')
    op.drop_column('reset_codes', 'attempts')
    op.drop_column('users', 'token_version')
