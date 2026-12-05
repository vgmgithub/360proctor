import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../sequelize.js';
export class Session extends Model {
}
Session.init({
    id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
    status: {
        type: DataTypes.ENUM('waiting', 'active', 'ended'),
        defaultValue: 'waiting',
        allowNull: false,
    },
}, { sequelize, tableName: 'sessions' });
