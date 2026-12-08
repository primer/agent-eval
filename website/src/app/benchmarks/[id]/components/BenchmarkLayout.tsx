'use client'

import {AppsIcon, type Icon} from '@primer/octicons-react'
import {Breadcrumbs, CounterLabel, NavList, PageHeader, PageLayout, UnderlineNav} from '@primer/react'
import type {Route} from 'next'
import NextLink from 'next/link'
import type {Benchmark} from '../../../../benchmarks'
import styles from './BenchmarkLayout.module.css'

type Breadcrumb = {
  label: string
  href: Route
}

type Tab = {
  id: string
  label: string
  href: Route
  icon: Icon
  counter?: number
}

type CapabilityNavigation = {
  allHref: Route
  allCurrent: boolean
  getCapabilityHref: (capabilityId: string) => Route
}

export function BenchmarkLayout({
  benchmark,
  capability,
  navigation,
  tabs,
  tabsLabel,
  currentTab,
  breadcrumbs,
  title,
  description,
  children,
}: {
  benchmark: Benchmark
  capability?: Benchmark['capabilities'][number]
  navigation: CapabilityNavigation
  tabs: ReadonlyArray<Tab>
  tabsLabel: string
  currentTab: Tab['id']
  breadcrumbs: ReadonlyArray<Breadcrumb>
  title: React.ReactNode
  description: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <PageLayout className={styles.layout} containerWidth="full" padding="none" columnGap="none">
      <PageLayout.Pane
        position="start"
        width="medium"
        padding="condensed"
        divider={{
          narrow: 'line',
          regular: 'line',
        }}
        aria-label="Benchmark navigation"
      >
        <NavList aria-label="Benchmark capabilities">
          <NavList.Item
            as={NextLink}
            href={navigation.allHref}
            aria-current={navigation.allCurrent ? 'page' : undefined}
          >
            <NavList.LeadingVisual>
              <AppsIcon />
            </NavList.LeadingVisual>
            All capabilities
          </NavList.Item>
          <NavList.Group title="Capabilities">
            {benchmark.capabilities.map(item => {
              return (
                <NavList.Item
                  key={item.id}
                  as={NextLink}
                  href={navigation.getCapabilityHref(item.id)}
                  aria-current={capability?.id === item.id ? 'page' : undefined}
                >
                  <span className="whitespace-normal">{item.name}</span>
                  <NavList.TrailingVisual>
                    <CounterLabel>{item.scenarios.length}</CounterLabel>
                  </NavList.TrailingVisual>
                </NavList.Item>
              )
            })}
          </NavList.Group>
        </NavList>
      </PageLayout.Pane>
      <PageLayout.Content as="div" padding="normal">
        <div className="flex min-w-0 flex-col gap-6">
          <PageHeader>
            <PageHeader.ContextArea hidden={false}>
              {/* Breadcrumbs renders a separator for every child, including `null`, so items come from an array */}
              <Breadcrumbs>
                {breadcrumbs.map(item => {
                  return (
                    <Breadcrumbs.Item key={item.href} as={NextLink} href={item.href}>
                      {item.label}
                    </Breadcrumbs.Item>
                  )
                })}
              </Breadcrumbs>
            </PageHeader.ContextArea>
            <PageHeader.TitleArea>
              <PageHeader.Title as="h1">{title}</PageHeader.Title>
            </PageHeader.TitleArea>
            <PageHeader.Description>{description}</PageHeader.Description>
            <PageHeader.Navigation as="div">
              <UnderlineNav aria-label={tabsLabel} variant="flush" className={styles.tabs}>
                {tabs.map(tab => {
                  return (
                    <UnderlineNav.Item
                      key={tab.id}
                      as={NextLink}
                      href={tab.href}
                      aria-current={tab.id === currentTab ? 'page' : undefined}
                      icon={tab.icon}
                      counter={tab.counter}
                    >
                      {tab.label}
                    </UnderlineNav.Item>
                  )
                })}
              </UnderlineNav>
            </PageHeader.Navigation>
          </PageHeader>
          {children}
        </div>
      </PageLayout.Content>
    </PageLayout>
  )
}
