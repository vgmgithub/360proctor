import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../sequelize.js';
export class SessionEvent extends Model {
    getPayload() {
        return this.payload ? JSON.parse(this.payload) : null;
    }
}
SessionEvent.init({
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    sessionId: { type: DataTypes.UUID, allowNull: false },
    eventType: { type: DataTypes.STRING(50), allowNull: false },
    // TEXT instead of JSON — MySQL 5.1 has no JSON column type (added in 5.7)
    payload: { type: DataTypes.TEXT, allowNull: true, defaultValue: null },
}, { sequelize, tableName: 'session_events', updatedAt: false });
