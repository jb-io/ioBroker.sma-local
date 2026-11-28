import { expect } from 'chai';
import { getDevices, getMessages, getMeta, type DeviceType } from '../../src/data';

const TYPES: DeviceType[] = ['TripowerX', 'EvCharger'];

describe('data (ennexOS device definitions)', () => {
    for (const type of TYPES) {
        describe(type, () => {
            it('describes the common grid power channel', () => {
                const definition = getDevices(type)['Measurement.GridMs.TotW'];

                expect(definition).to.include({ unit: '18', displayGroup: '835', valueType: 'SCALAR' });
            });

            it('has a translation for unit, display group and name of that channel', () => {
                const definition = getDevices(type)['Measurement.GridMs.TotW'];

                for (const [lang, expected] of [
                    ['de', 'Leistung'],
                    ['en', 'Power'],
                ] as const) {
                    const meta = getMeta(type, lang).META;
                    expect(meta[definition.translationId], lang).to.equal(expected);
                    expect(meta[definition.unit], lang).to.equal('W');
                    expect(meta[definition.displayGroup], lang).to.be.a('string').and.not.empty;
                }
            });

            it('declares a known value type for every definition', () => {
                const valueTypes = new Set(Object.values(getDevices(type)).map(({ valueType }) => valueType));

                // main.ts maps SCALAR to number and TEXT to string, everything else stays "mixed".
                expect([...valueTypes].sort()).to.deep.equal(['ENUM', 'SCALAR', 'TEXT']);
            });

            it('provides the messages in both languages', () => {
                const de = getMessages(type, 'de');
                const en = getMessages(type, 'en');

                expect(de).to.have.property('GENERIC');
                expect(en).to.have.property('GENERIC');
                expect(en.GENERIC.OK).to.equal('OK');
                expect(de.GENERIC.CANCEL).to.not.equal(en.GENERIC.CANCEL);
            });
        });
    }

    it('keeps the data of both device types apart', () => {
        expect(getDevices('EvCharger')).to.have.property('Parameter.DcCfg.DcSrc.ASpt');
        expect(getDevices('TripowerX')).to.not.have.property('Parameter.DcCfg.DcSrc.ASpt');
        expect(getDevices('TripowerX')).to.have.property('Parameter.Nameplate.CmpBMS.SwRevTxt');
        expect(getDevices('EvCharger')).to.not.have.property('Parameter.Nameplate.CmpBMS.SwRevTxt');
    });

    it('translates differently per language', () => {
        expect(getMeta('TripowerX', 'de').META['20']).to.not.equal(getMeta('TripowerX', 'en').META['20']);
    });
});
