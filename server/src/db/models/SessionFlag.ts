import { DataTypes, Model, type Optional } from 'sequelize';
import { sequelize } from '../sequelize.js';
import type { ExamFlagType } from '@360/shared';

interface SessionFlagAttributes {
  id:        number;
  sessionId: string;
  flagType:  ExamFlagType;
  count:     number;
  threshold: number;   // configurable — stored per flag so it can be changed per exam
}

type SessionFlagCreation = Optional<SessionFlagAttributes, 'id' | 'count' | 'threshold'>;

export class SessionFlag extends Model<SessionFlagAttributes, SessionFlagCreation> {
  declare id:        number;
  declare sessionId: string;
  declare flagType:  ExamFlagType;
  declare count:     number;
  declare threshold: number;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

SessionFlag.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    sessionId: { type: DataTypes.UUID, allowNull: false },
    flagType: {
      type: DataTypes.ENUM('no_face', 'multi_face', 'mobile_detected', 'laptop_detected', 'tab_switch', 'looking_away'),
      allowNull: false,
    },
    // Current violation count for this flag type in this session
    count: { type: DataTypes.INTEGER, defaultValue: 0, allowNull: false },
    // How many violations before the session is terminated (configurable per exam)
    threshold: { type: DataTypes.INTEGER, defaultValue: 5, allowNull: false },
  },
  {
    sequelize,
    tableName: 'session_flags',
    indexes: [
      // One row per (session, flagType) — upsert pattern
      { unique: true, fields: ['session_id', 'flag_type'] },
    ],
  },
);
