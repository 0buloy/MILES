// Monthly budget with alerts at 33%, 67% and 93% of $150 (≈ $50 / $100 / $140), emailed to you.
// Deploy (subscription scope): az deployment sub create -l <region> -f infra/budget.bicep -p contactEmail=<you@example.com>
// The email is passed at deploy time and never stored in this repository.

targetScope = 'subscription'

param contactEmail string
param amount int = 150
param startDate string = '${utcNow('yyyy-MM')}-01'

resource budget 'Microsoft.Consumption/budgets@2023-11-01' = {
  name: 'miles-monthly'
  properties: {
    category: 'Cost'
    amount: amount
    timeGrain: 'Monthly'
    timePeriod: { startDate: startDate }
    notifications: {
      at50: { enabled: true, operator: 'GreaterThanOrEqualTo', threshold: 33, thresholdType: 'Actual', contactEmails: [ contactEmail ] }
      at100: { enabled: true, operator: 'GreaterThanOrEqualTo', threshold: 67, thresholdType: 'Actual', contactEmails: [ contactEmail ] }
      at140: { enabled: true, operator: 'GreaterThanOrEqualTo', threshold: 93, thresholdType: 'Actual', contactEmails: [ contactEmail ] }
      forecast: { enabled: true, operator: 'GreaterThanOrEqualTo', threshold: 100, thresholdType: 'Forecasted', contactEmails: [ contactEmail ] }
    }
  }
}
