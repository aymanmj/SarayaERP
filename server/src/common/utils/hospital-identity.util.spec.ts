import {
  resolveHospitalAddress,
  resolveHospitalDisplayName,
} from './hospital-identity.util';

describe('hospital-identity.util', () => {
  it('prefers Arabic display name and name in ar mode and falls back to English', () => {
    expect(
      resolveHospitalDisplayName(
        {
          name: 'Tripoli Medical',
          nameAr: 'مركز طرابلس الطبي',
          displayName: 'Tripoli Center',
          displayNameAr: 'مستشفى طرابلس التخصصي',
        },
        'ar',
      ),
    ).toBe('مستشفى طرابلس التخصصي');

    expect(
      resolveHospitalDisplayName(
        {
          name: 'Tripoli Medical',
          nameAr: 'مركز طرابلس الطبي',
          displayName: 'Tripoli Center',
          displayNameAr: 'مستشفى طرابلس التخصصي',
        },
        'en',
      ),
    ).toBe('Tripoli Center');
  });

  it('never falls back to hardcoded Saraya Hospital when hospital metadata is absent', () => {
    expect(resolveHospitalDisplayName(null, 'ar')).toBe('');
    expect(resolveHospitalDisplayName(undefined, 'en')).toBe('');
    expect(resolveHospitalDisplayName({ name: '   ', displayName: null })).toBe(
      '',
    );
  });

  it('formats multi-part hospital addresses by locale', () => {
    expect(
      resolveHospitalAddress(
        {
          addressLine1: 'Airport Road',
          addressLine1Ar: 'طريق المطار',
          addressLine2: 'District 4',
          city: 'طرابلس',
        },
        'ar',
      ),
    ).toBe('طريق المطار - District 4 - طرابلس');

    expect(
      resolveHospitalAddress(
        {
          addressLine1: 'Airport Road',
          addressLine1Ar: 'طريق المطار',
          city: 'Tripoli',
        },
        'en',
      ),
    ).toBe('Airport Road - Tripoli');
  });
});
